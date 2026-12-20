import ts from "@typescript/typescript6";
import { TlaTypeScriptError } from "../../errors";
import { KEYWORDS } from "../../lexer";
import { parseModule } from "../../parser";
import type { Definition, Expression } from "../../ast";
import { compareNames } from "../../obligations/module";
import { getSetBound } from "../../values";
import { formatString } from "../../printer";
import {
  type FunctionNode,
  getCommonJsExports,
  type CommonJsFunction,
  getAnyFunction,
  getBoundNames,
  hasExports,
  hasModifier,
  isCast,
  isObjectType,
  isPlain,
  isScript,
  isTypeReference,
  skipCasts,
} from "../context";
import { isProcessDeclared, isProcessExit } from "../common-js";
import { createNames, getFreshName } from "../names";
import { getOuterParts } from "./locals";
import { getUnitsOf } from "./units";
import { type CallSite, createCallSiteFinder } from "./call-sites";
import { createProgram, getCompiledText, type Library, parseFile } from "../program";
import { getHostSystem } from "../system";
import { createModuleExports } from "./module-exports";
import { createComponentReader, type ReactProject } from "./react";

const {
  isArrayBindingPattern,
  isArrayLiteralExpression,
  isArrayTypeNode,
  isArrowFunction,
  isBigIntLiteral,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isCallExpression,
  isClassDeclaration,
  isClassExpression,
  isClassLike,
  isComputedPropertyName,
  isElementAccessExpression,
  isEnumMember,
  isExportAssignment,
  isExportDeclaration,
  isExpression,
  isExpressionStatement,
  isForInStatement,
  isForOfStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isFunctionTypeNode,
  isGetAccessorDeclaration,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isInterfaceDeclaration,
  isLiteralExpression,
  isLiteralTypeNode,
  isMappedTypeNode,
  isMethodDeclaration,
  isNamedExports,
  isNamedImports,
  isNamedTupleMember,
  isNamespaceImport,
  isNewExpression,
  isNoSubstitutionTemplateLiteral,
  isNonNullExpression,
  isNumericLiteral,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParameter,
  isParenthesizedExpression,
  isParenthesizedTypeNode,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignature,
  isReturnStatement,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isSourceFile,
  isSpreadAssignment,
  isSpreadElement,
  isStringLiteral,
  isStringLiteralLike,
  isTaggedTemplateExpression,
  isTemplateExpression,
  isThrowStatement,
  isTupleTypeNode,
  isTypeAliasDeclaration,
  isTypeNode,
  isTypeOperatorNode,
  isTypeReferenceNode,
  isUnionTypeNode,
  isVariableDeclaration,
  isVariableStatement,
  isYieldExpression,
} = ts;

import { getExportLines, SKIPPED_EXPORT, type ExportCounts } from "./export-lines";
export { getExportLines, SKIPPED_EXPORT, type ExportCounts };

export interface StateVariable {
  name: string;
}

export interface JsTlaScript {
  isScript: true;
  notes: string[];
  exportCounts: ExportCounts | undefined;
}

export const getScriptEntry = (sourceFile: ts.SourceFile): JsTlaScript | undefined => {
  const commonJs = getCommonJsExports(sourceFile);
  if (!isScript(sourceFile, commonJs)) return undefined;
  return {
    isScript: true,
    notes: [],
    exportCounts: hasExports(sourceFile, commonJs)
      ? { called: 0, functions: 0, calledOnLiterals: 0 }
      : undefined,
  };
};

type BindingNode = ts.Identifier | ts.FunctionDeclaration | ts.ExportAssignment;

interface Declared {
  name: string;
  declaration: ts.FunctionDeclaration | ts.VariableDeclaration | ts.ExportAssignment;
  identifier: BindingNode;
}

interface Exported {
  name: string;
  declaration: ts.Node;
  identifier: BindingNode;
  node: FunctionNode | ts.SignatureDeclaration;
  body: ts.ConciseBody;
  tags: Map<string, string>;
  signature?: { value: ts.Signature; note: string; isArityDispatched: boolean };
  label?: string;
  imported?: { file: ts.SourceFile; name: string; path: string };
}

export interface ModelRefinement {
  readonly name: string;
  readonly target: string;
  readonly spec: string | undefined;
}

interface SymmetricType {
  name: string;
  values: string[];
  explicit?: boolean;
}

interface Parameter {
  node: ts.ParameterDeclaration;
  name: string;
  symbol: ts.Symbol | undefined;
  type: ts.Type;
  props: ReadonlySet<string> | undefined;
}

interface ListedProps {
  kind: "listed";
}

interface StoppedProps {
  kind: "stopped";
  reason: string;
}

interface NarrowedProps {
  kind: "narrowed";
  sampled: ts.Symbol[];
  leftOut: ts.Symbol[];
  unread: number;
}

type PropsPlan = ListedProps | StoppedProps | NarrowedProps;

interface Domain {
  text: string;
  size: number;
  isTagged?: boolean;
}

interface ExportFacts {
  parameters: Parameter[];
  domains: (Domain | Infinite)[];
  assumed: string[];
  guarded: ReadonlyMap<Parameter, boolean>;
}

interface ReachedModule {
  binding: string;
  specifier: string;
}

const getBindingName = (node: BindingNode) => (isIdentifier(node) ? node.text : "*default*");

interface CalledPath {
  path: readonly string[];
  module?: ReachedModule;
  isNew: boolean;
  runner: readonly string[] | undefined;
}

interface ConstructorParameter {
  name: string;
  type: ts.Type;
  node: ts.TypeNode | undefined;
  isOptional: boolean;
}

interface DeclaredParameter extends ConstructorParameter {
  isRest: boolean;
}

interface Constructor extends CalledPath {
  parameters: ConstructorParameter[];
  returned: ts.Type;
  typeParameters: readonly ts.Type[];
}

interface ConstructedPart {
  constructor: Constructor;
  domains: Domain[];
}

interface DeferredField {
  token: string;
  constructor: Constructor;
  domains: readonly Domain[];
}

interface Substitution {
  type: ts.Type;
  level: number;
}

type ExpansionKey = ts.Type | ts.Symbol | undefined;

type DomainEffect =
  | { kind: "note"; group: number; note: string }
  | { kind: "unsure"; group: number }
  | { kind: "field"; index: number; deferred: DeferredField };

interface DomainFrame {
  mostExpanding: number;
  leastExpandingCut: number;
  mostConstructing: number;
  leastConstructingCut: number;
  expandingDepth: number;
  constructingDepth: number;
  effectStart: number;
  reads: Map<ts.Type, Substitution | undefined>;
  keys: Set<number>;
  targets: Set<number>;
  isOuter: boolean;
}

interface DomainSearch {
  node?: ts.TypeNode;
  isHeldOptional?: boolean;
  isMethod?: boolean;
  props?: ReadonlySet<string>;
}

interface FieldSearch {
  isHeldOptional?: (position: number) => boolean;
  isMethod?: boolean;
}

interface StoredDepths {
  mostExpanding: number | undefined;
  leastExpandingCut: number | undefined;
  mostConstructing: number | undefined;
  leastConstructingCut: number | undefined;
}

interface DomainRow extends StoredDepths {
  order: number;
  found: (Domain | Infinite)[];
  effects: readonly DomainEffect[];
  firstName: number;
  endName: number;
  readsStart: number;
  readsEnd: number;
  keysStart: number;
  targetsStart: number;
  targetsEnd: number;
}

const hasId = (ids: Int32Array, start: number, end: number, id: number) => {
  let low = start;
  let high = end - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const found = ids[middle];
    if (found === id) return true;
    if (found < id) low = middle + 1;
    else high = middle - 1;
  }
  return false;
};

interface DomainRowNode {
  rows: readonly DomainRow[];
  next: Map<ts.Type, Map<ts.Type, DomainRowNode>> | undefined;
}

interface DomainRowTree extends DomainRowNode {
  mask: number;
  node: ts.TypeNode | undefined;
  isHeldOptional: boolean;
  isMethod: boolean;
  props: ReadonlySet<string> | undefined;
  isSampling: boolean;
  eagerRung: number;
  numberRung: number;
  isRunAllowed: boolean;
}

interface WrittenMember {
  type: ts.Type;
  node?: ts.TypeNode;
}

interface WrittenPlace {
  place: number;
  node: ts.TypeNode | undefined;
}

interface Infinite {
  type: ts.Type | undefined;
  reason: string;
  // Whether TLC can't compare the values, which tla-ts could list.
  isIncomparable?: boolean;
}

interface Shape {
  kind: "model" | "boolean" | "number" | "bigint" | "string" | "set" | "function";
  keys?: Shape;
  values?: ReadonlyMap<string, Shape>;
  rest?: Shape;
}

const TEMPORAL_TAGS = new Map([
  ["eventually", (value: string) => `<>(${value})`],
  ["alwaysEventually", (value: string) => `[]<>(${value})`],
  ["eventuallyAlways", (value: string) => `<>[](${value})`],
]);

const PREDICATE_TAGS = new Map([
  ["constraint", "CONSTRAINTS"],
  ["actionConstraint", "ACTION_CONSTRAINTS"],
]);

const VALUE_TAGS = new Set([
  ...TEMPORAL_TAGS.keys(),
  ...PREDICATE_TAGS.keys(),
  "always",
  "leadsTo",
  "view",
  "refines",
]);

const REMOVED_TAGS = new Map([
  [
    "initially",
    "Remove @initially: call process.exit() at the top level where the model may not start",
  ],
  ["terminating", "Remove @terminating: call process.exit() in an action where the model may stop"],
  [
    "noDeadlock",
    "Remove @noDeadlock: export an action that only calls process.exit(), so the model may stop in any state",
  ],
  ["postcondition", "Remove @postcondition: tla-ts doesn't check a function after the search"],
]);

const KNOWN_TAGS = new Set([...VALUE_TAGS, "fair", "strongFair", "symmetric"]);

const MUTATING_METHODS = new Set([
  "push",
  "unshift",
  "pop",
  "shift",
  "add",
  "delete",
  "clear",
  "set",
  "getOrInsert",
  "getOrInsertComputed",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
  "splice",
]);

const MAX_ARRAY_LENGTH = 3;

const MOST_CONSTRUCTED_DEPTH = 2;

const MOST_PATH_LENGTH = 3;

const MOST_NESTED_TYPES = 24;

const NO_TYPES: readonly ts.Type[] = [];

export const UNKNOWN_VALUES = [
  { label: "undefined", value: "[s |-> s, v |-> Undefined]", lowered: "Undefined" },
  { label: "null", value: "[s |-> s, v |-> Null]", lowered: "Null" },
  { label: "0", value: "[s |-> s, v |-> IntV(0)]", lowered: "IntV(0)" },
  { label: '""', value: "[s |-> s, v |-> Str(<<>>)]", lowered: "Str(<<>>)" },
  { label: "true", value: "[s |-> s, v |-> Bool(TRUE)]", lowered: "Bool(TRUE)" },
  {
    label: "{}",
    value: "NewRecord(s, <<>>)",
    lowered: '[type |-> "lobject", keys |-> <<>>, vals |-> <<>>]',
  },
  { label: "[]", value: "NewArray(s, <<>>)", lowered: '[type |-> "larray", elems |-> <<>>]' },
];

export const STRING_VALUES = ["", "a", "b"];

export const DATE_VALUES = [
  "Invalid Date",
  "-271821-04-20T00:00:00.000Z",
  "1969-12-31T23:59:59.999Z",
  "1970-01-01T00:00:00.000Z",
  "2024-02-29T12:30:45.678Z",
  "+275760-09-13T00:00:00.000Z",
];

const TAGGED_KINDS = new Set(["number", "string", "bigint"]);

const MODEL_LITERALS = new Set(["Null", "Undefined"]);

const TAGGED_SHAPE: Shape = { kind: "function", keys: { kind: "string" }, values: new Map() };

const MOST_TYPE_CHARACTERS = 320;

const INTRINSICS = [
  { keyword: ts.SyntaxKind.AnyKeyword, flag: ts.TypeFlags.Any },
  { keyword: ts.SyntaxKind.UnknownKeyword, flag: ts.TypeFlags.Unknown },
  { keyword: ts.SyntaxKind.StringKeyword, flag: ts.TypeFlags.String },
  { keyword: ts.SyntaxKind.NumberKeyword, flag: ts.TypeFlags.Number },
  { keyword: ts.SyntaxKind.BigIntKeyword, flag: ts.TypeFlags.BigInt },
  { keyword: ts.SyntaxKind.BooleanKeyword, flag: ts.TypeFlags.Boolean },
  { keyword: ts.SyntaxKind.SymbolKeyword, flag: ts.TypeFlags.ESSymbol },
  { keyword: ts.SyntaxKind.VoidKeyword, flag: ts.TypeFlags.Void },
  { keyword: ts.SyntaxKind.NeverKeyword, flag: ts.TypeFlags.Never },
  { keyword: ts.SyntaxKind.ObjectKeyword, flag: ts.TypeFlags.NonPrimitive },
];

const FIRST_LITERALS = ["Undefined", "Null", "FALSE", "TRUE"];

const UNTYPED_KIND = "any, as an untyped parameter is";

const ANY_KIND = "any";

const UNLISTED_KINDS = [
  UNTYPED_KIND,
  ANY_KIND,
  "unknown",
  "a function",
  "an instance of a class",
  "an object with methods",
];

const VALUE_KINDS = ["string", "number", "bigint", "boolean", "array", "Set", "Map", "object"];

interface Rung {
  values: readonly number[];
  length: number;
  numbers: Domain;
}

const RUNGS: readonly Rung[] = [
  { values: [0, 1, 2], length: MAX_ARRAY_LENGTH, numbers: { text: "-3..3", size: 7 } },
  { values: [0, 1], length: 2, numbers: { text: "-1..1", size: 3 } },
  { values: [0], length: 1, numbers: { text: "0..1", size: 2 } },
];

const ALL_RUNGS = (1 << RUNGS.length) - 1;

const NO_DOMAINS: Domain[] = [];

const NOT_LISTED: (Domain | Infinite)[] = [];

const NOT_CONSTRUCTED: (Domain | undefined)[] = RUNGS.map(() => undefined);

const NO_PARTS: ConstructedPart[] = [];

const LISTED_PROPS: ListedProps = { kind: "listed" };

const NO_NOTES: string[] = [];

const NO_ROWS: readonly DomainRow[] = [];

const NO_EFFECTS: readonly DomainEffect[] = [];

const getStoredDepth = (depth: number, base: number) =>
  Number.isFinite(depth) ? depth - base : undefined;

const getUniform = (found: Domain | Infinite) => RUNGS.map(() => found);

const getRungMask = (mask: number, isIncluded: (index: number) => boolean) => {
  let included = 0;
  for (let index = 0; index < RUNGS.length; index++) {
    if (mask & (1 << index) && isIncluded(index)) included |= 1 << index;
  }
  return included;
};

const getLowestRung = (mask: number) => 31 - Math.clz32(mask & -mask);

const mapRungs = <Result>(
  mask: number,
  inputs: readonly (readonly unknown[] | undefined)[],
  get: (index: number, group: number) => Result,
) => {
  const results: Result[] = [];
  let assigned = 0;
  for (let index = 0; index < RUNGS.length; index++) {
    if ((mask & (1 << index)) === 0 || assigned & (1 << index)) continue;
    const group = getRungMask(mask & ~assigned, (other) =>
      inputs.every((input) => input === undefined || input[other] === input[index]),
    );
    assigned |= group;
    const result = get(index, group);
    for (let other = index; other < RUNGS.length; other++) {
      if (group & (1 << other)) results[other] = result;
    }
  }
  return results;
};

const FIELD_MARK = "\u0001";

const NAME_MARK = "\u0002";

const MOST_FIELD_SUFFIX = `_${Number.MAX_SAFE_INTEGER}`.length;

const replaceTokens = (text: string, mark: string, replace: (token: string) => string) => {
  if (!text.includes(mark)) return text;
  let replaced = "";
  let start = 0;
  let isQuoted = false;
  for (let position = 0; position < text.length; position++) {
    const character = text[position];
    if (isQuoted) {
      if (character === "\\") position++;
      else if (character === '"') isQuoted = false;
    } else if (character === '"') {
      isQuoted = true;
    } else if (character === mark) {
      const end = text.indexOf(mark, position + 1) + 1;
      replaced += text.slice(start, position) + replace(text.slice(position, end));
      start = end;
      position = end - 1;
    }
  }
  return replaced + text.slice(start);
};

const INSTANTIATED_LISTS = 10_000;

const MOST_DOMAIN_CHARACTERS = 1_000_000;

const GUARDED = "GuardedSet";

const MODEL_NAMES = new Set(["heap", "model", GUARDED]);

const isOneTypoApart = (name: string, other: string) => {
  const [shorter, longer] = name.length <= other.length ? [name, other] : [other, name];
  const start = [...shorter].findIndex((character, index) => character !== longer[index]);
  if (start === -1) return longer.length - shorter.length === 1;
  if (longer.length - shorter.length === 1) return shorter.slice(start) === longer.slice(start + 1);
  return (
    longer.length === shorter.length &&
    (shorter.slice(start + 1) === longer.slice(start + 1) ||
      (shorter[start] === longer[start + 1] &&
        shorter[start + 1] === longer[start] &&
        shorter.slice(start + 2) === longer.slice(start + 2)))
  );
};

const getTags = (node: ts.Node) =>
  new Map(
    ts.getJSDocTags(node).flatMap((tag): [string, string][] => {
      const name = tag.tagName.text;
      const removal = REMOVED_TAGS.get(name);
      if (removal !== undefined) throw new TlaTypeScriptError(removal, tag);
      if (!KNOWN_TAGS.has(name)) {
        if ([...KNOWN_TAGS].some((known) => isOneTypoApart(name, known))) {
          throw new TlaTypeScriptError(`Unknown tag: @${name}`, tag);
        }
        return [];
      }
      return [[name, ts.getTextOfJSDocComment(tag.comment)?.trim() ?? ""]];
    }),
  );

const getRoot = (node: ts.Expression): ts.Expression =>
  isPropertyAccessExpression(node) ||
  isElementAccessExpression(node) ||
  isParenthesizedExpression(node) ||
  isNonNullExpression(node)
    ? getRoot(node.expression)
    : node;

const getWritten = (node: ts.Node) => {
  if (
    isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    return node.left;
  }
  if (
    (isPostfixUnaryExpression(node) || isPrefixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return node.operand;
  }
  return isCallExpression(node) &&
    isPropertyAccessExpression(node.expression) &&
    MUTATING_METHODS.has(node.expression.name.text) &&
    !isArrayLiteralExpression(skipCasts(node.expression.expression))
    ? node.expression.expression
    : undefined;
};

const getWrittenRoots = (target: ts.Expression): ts.Expression[] => {
  if (isArrayLiteralExpression(target)) return target.elements.flatMap(getWrittenRoots);
  if (isObjectLiteralExpression(target)) {
    return target.properties.flatMap((property) =>
      isPropertyAssignment(property)
        ? getWrittenRoots(property.initializer)
        : isShorthandPropertyAssignment(property)
          ? [property.name]
          : isSpreadAssignment(property)
            ? getWrittenRoots(property.expression)
            : [],
    );
  }
  if (isSpreadElement(target)) return getWrittenRoots(target.expression);
  return [getRoot(target)];
};

const isBareReturn = (statement: ts.Statement): boolean =>
  isReturnStatement(statement)
    ? statement.expression === undefined
    : isBlock(statement) &&
      statement.statements.length === 1 &&
      isBareReturn(statement.statements[0]);

const isAlwaysThrowing = (node: FunctionNode) => {
  const body = node.body;
  const isReturning = (inner: ts.Node): boolean =>
    isReturnStatement(inner) ||
    (!isFunctionLike(inner) && (ts.forEachChild(inner, isReturning) ?? false));
  return (
    body !== undefined &&
    isBlock(body) &&
    isPlain(node) &&
    body.statements.length > 0 &&
    isThrowStatement(body.statements[body.statements.length - 1]) &&
    !isReturning(body)
  );
};

const isInertValue = (argument: ts.Expression): boolean =>
  isLiteralExpression(argument) ||
  isIdentifier(argument) ||
  isFunctionExpression(argument) ||
  isArrowFunction(argument) ||
  [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(
    argument.kind,
  ) ||
  (isPrefixUnaryExpression(argument) &&
    argument.operator === ts.SyntaxKind.MinusToken &&
    (isNumericLiteral(argument.operand) || isBigIntLiteral(argument.operand))) ||
  (isArrayLiteralExpression(argument) && argument.elements.every(isInertValue)) ||
  (isObjectLiteralExpression(argument) &&
    argument.properties.every(
      (property) =>
        isPropertyAssignment(property) &&
        !isComputedPropertyName(property.name) &&
        isInertValue(property.initializer),
    ));

const junction = (bullet: string, items: readonly string[]) =>
  items.length === 1 ? items[0] : items.map((item) => `\n  ${bullet} ${item}`).join("");

const isTlcInteger = (value: number) => Number.isInteger(value) && Math.abs(value) < 2 ** 31;

const isNumericKey = (key: string) => /^(?:0|-?[1-9]\d*)$/.test(key) && isTlcInteger(Number(key));

const isFieldName = (key: string) => /^\w*[A-Za-z]\w*$/.test(key) && !KEYWORDS.has(key);

const isInfinite = (domain: string | Infinite): domain is Infinite => typeof domain !== "string";

const isUnlisted = (domain: Domain | Infinite): domain is Infinite => "reason" in domain;

const isInterfaceType = (type: ts.Type): type is ts.InterfaceType =>
  isObjectType(type) && (type.objectFlags & ts.ObjectFlags.ClassOrInterface) !== 0;

const isTupleTarget = (type: ts.GenericType): type is ts.TupleType =>
  (type.objectFlags & ts.ObjectFlags.Tuple) !== 0;

export const ANY_TERM = '[kind |-> "any"]';

const TYPE_KINDS = [
  { flag: ts.TypeFlags.Undefined | ts.TypeFlags.Void, kinds: ["undefined"] },
  { flag: ts.TypeFlags.Null, kinds: ["null"] },
  { flag: ts.TypeFlags.BooleanLike, kinds: ["boolean"] },
  { flag: ts.TypeFlags.NumberLike, kinds: ["number"] },
  { flag: ts.TypeFlags.StringLike, kinds: ["string"] },
  { flag: ts.TypeFlags.BigIntLike, kinds: ["bigint"] },
  { flag: ts.TypeFlags.ESSymbolLike, kinds: ["symbol"] },
  { flag: ts.TypeFlags.NonPrimitive, kinds: ["object", "function"] },
];

const getKindSet = (kinds: readonly string[]) =>
  `{${kinds.map((kind) => JSON.stringify(kind)).join(", ")}}`;

const getKindTerm = (kinds: readonly string[]) =>
  `[kind |-> "kind", kinds |-> ${getKindSet(kinds)}]`;

const isSubstitutionType = (type: ts.Type): type is ts.SubstitutionType =>
  (type.flags & ts.TypeFlags.Substitution) !== 0;

const isNoInferType = (type: ts.Type): type is ts.SubstitutionType =>
  isSubstitutionType(type) && (type.constraint.flags & ts.TypeFlags.Unknown) !== 0;

interface NodePrinter {
  printNode(hint: ts.EmitHint, node: ts.Node, sourceFile: ts.SourceFile | undefined): string;
}

const hasUnionNode = (node: ts.Node): boolean =>
  isUnionTypeNode(node) || ts.forEachChild(node, hasUnionNode) === true;

const getTypeName = (type: ts.Type) => type.getSymbol()?.getName() ?? "";

const getCollectionType = (type: ts.Type) => {
  const declaration = type.getSymbol()?.valueDeclaration;
  const base =
    declaration !== undefined &&
    isClassLike(declaration) &&
    declaration.members.every((member) => hasModifier(member, ts.SyntaxKind.StaticKeyword))
      ? type.getBaseTypes()?.at(0)
      : undefined;
  return base !== undefined && ["Set", "Map"].includes(getTypeName(base)) ? base : type;
};

const isSetType = (type: ts.Type) =>
  ["Set", "ReadonlySet"].includes(getTypeName(getCollectionType(type)));

const isMapType = (type: ts.Type) =>
  ["Map", "ReadonlyMap"].includes(getTypeName(getCollectionType(type)));

const isLocation = (value: object) => !("kind" in value) && ("line" in value || "start" in value);

const addBoundNames = (value: unknown, bound: Map<string, number>) => {
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) addBoundNames(item, bound);
    return;
  }
  for (const key of Object.keys(value)) {
    const inner: unknown = Reflect.get(value, key);
    if (key === "pattern" && typeof inner === "object" && inner !== null) {
      const name: unknown = Reflect.get(inner, "name");
      if (typeof name === "string" && !bound.has(name)) bound.set(name, bound.size);
      const innerNames: unknown = Reflect.get(inner, "names");
      if (Array.isArray(innerNames)) {
        for (const item of innerNames) {
          if (typeof item === "string" && !bound.has(item)) bound.set(item, bound.size);
        }
      }
    }
    addBoundNames(inner, bound);
  }
};

const writeDomainKey = (
  key: string,
  value: unknown,
  bound: ReadonlyMap<string, number>,
): string | undefined => {
  if (typeof value === "string") {
    const numbered = key === "name" || key === "operator" ? bound.get(value) : undefined;
    return numbered === undefined ? JSON.stringify(value) : String(numbered);
  }
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value !== "object") return undefined;
  if (value === null) return "null";
  if (Array.isArray(value)) {
    let text = "[";
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      const numbered = key === "names" && typeof item === "string" ? bound.get(item) : undefined;
      text += `${index === 0 ? "" : ","}${numbered === undefined ? (writeDomainKey(String(index), item, bound) ?? "null") : String(numbered)}`;
    }
    return `${text}]`;
  }
  if (isLocation(value)) return undefined;
  let text = "{";
  for (const innerKey of Object.keys(value)) {
    const written = writeDomainKey(innerKey, Reflect.get(value, innerKey), bound);
    if (written === undefined) continue;
    text += `${text.length === 1 ? "" : ","}${JSON.stringify(innerKey)}:${written}`;
  }
  return `${text}}`;
};

export const getDomainKey = (domain: Expression | readonly Definition[]) => {
  const bound = new Map<string, number>();
  addBoundNames(domain, bound);
  return writeDomainKey("", domain, bound) ?? "";
};

export const frameModel = (
  source: string,
  fileName: string,
  library?: Library,
  reserved: ReadonlySet<string> = new Set(),
  // The most values that TLC puts in a set, as its -maxSetSize sets it.
  setBound = getSetBound(),
  localNames: ReadonlySet<string> = new Set(),
  system = getHostSystem(),
  react?: ReactProject,
  heldExports: ReadonlyMap<number, string> = new Map(),
  compiled = parseFile(fileName, getCompiledText(fileName, source, system)),
  isService = false,
) => {
  const program = createProgram(source, fileName.replaceAll("\\", "/"), library, system);
  const sourceFile = program.sourceFile;
  const checker = program.checker;
  const names = createNames(new Set([...MODEL_NAMES, ...reserved]));
  const fieldNames = createNames(new Set());
  const getSymbol = (node: ts.Node) =>
    isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  const isAwaited = (node: ts.SignatureDeclaration) =>
    (isFunctionDeclaration(node) || isArrowFunction(node) || isFunctionExpression(node)) &&
    !isPlain(node) &&
    node.asteriskToken === undefined;
  const isStarted = (node: ts.SignatureDeclaration) => isService && isAwaited(node);
  const getCalledFunction = (node: ts.Node | undefined) => {
    const found = getAnyFunction(node);
    return found !== undefined && (isPlain(found) || isAwaited(found)) ? found : undefined;
  };
  const getTopLevelDeclaration = (symbol: ts.Symbol | undefined) => {
    const declaration =
      symbol?.declarations?.find(
        (candidate) => isFunctionDeclaration(candidate) && candidate.body !== undefined,
      ) ?? symbol?.valueDeclaration;
    if (declaration === undefined || declaration.getSourceFile() !== sourceFile) return undefined;
    if (isFunctionDeclaration(declaration) && isSourceFile(declaration.parent)) {
      return declaration;
    }
    return isVariableDeclaration(declaration) &&
      isVariableStatement(declaration.parent.parent) &&
      isSourceFile(declaration.parent.parent.parent) &&
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0
      ? declaration
      : undefined;
  };
  const tags = new Map<ts.Node, Map<string, string>>(
    sourceFile.statements.map((statement) => [statement, getTags(statement)]),
  );
  for (const [statement, statementTags] of tags) {
    if (statementTags.has("symmetric") && !isTypeAliasDeclaration(statement)) {
      throw new TlaTypeScriptError("@symmetric can only tag a type alias", statement);
    }
  }
  const symmetric = getSymmetricTypes(sourceFile, checker, tags);
  const getDeclared = (statement: ts.Statement): Declared[] => {
    if (isFunctionDeclaration(statement) && statement.body !== undefined) {
      return [
        {
          name: statement.name?.text ?? "default",
          declaration: statement,
          identifier: statement.name ?? statement,
        },
      ];
    }
    if (
      isExportAssignment(statement) &&
      statement.isExportEquals !== true &&
      getCalledFunction(statement)?.body !== undefined
    ) {
      return [{ name: "default", declaration: statement, identifier: statement }];
    }
    if (
      !isVariableStatement(statement) ||
      (ts.getCombinedModifierFlags(statement.declarationList.declarations[0]) &
        ts.ModifierFlags.Ambient) !==
        0
    ) {
      return [];
    }
    return statement.declarationList.declarations.flatMap((declaration) =>
      getBoundNames(declaration.name).map((identifier) => ({
        name: identifier.text,
        declaration,
        identifier,
      })),
    );
  };
  const declarations = sourceFile.statements.flatMap(getDeclared);
  const isLiteralObject = (symbol: ts.Symbol) => {
    const declaration = symbol.valueDeclaration;
    const initializer =
      declaration !== undefined &&
      isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined
        ? skipCasts(declaration.initializer)
        : undefined;
    const constructed =
      initializer !== undefined && isNewExpression(initializer)
        ? getSymbol(initializer.expression)
        : undefined;
    return (
      initializer !== undefined &&
      (isObjectLiteralExpression(initializer) ||
        isArrayLiteralExpression(initializer) ||
        (constructed !== undefined &&
          ["Map", "Set", "Array"].includes(constructed.name) &&
          (constructed.declarations ?? []).every(
            (inner) => inner.getSourceFile().isDeclarationFile,
          )))
    );
  };
  const changed = new Set<ts.Symbol>();
  const findChanged = (node: ts.Node): void => {
    const written = getWritten(node);
    if (written !== undefined && ts.findAncestor(node, isFunctionLike) !== undefined) {
      for (const root of getWrittenRoots(written)) {
        const symbol = isIdentifier(root) ? getSymbol(root) : undefined;
        if (symbol !== undefined && isLiteralObject(symbol)) changed.add(symbol);
      }
    }
    ts.forEachChild(node, findChanged);
  };
  findChanged(sourceFile);
  const isLet = (declared: Declared) => {
    const declaration = declared.declaration;
    const symbol = getSymbol(declared.identifier);
    const initializer =
      isVariableDeclaration(declaration) && declaration.initializer !== undefined
        ? skipCasts(declaration.initializer)
        : undefined;
    return (
      isVariableDeclaration(declaration) &&
      ((declaration.parent.flags & ts.NodeFlags.Const) === 0 ||
        !isIdentifier(declaration.name) ||
        (symbol !== undefined && changed.has(symbol))) &&
      !(
        initializer !== undefined &&
        (isArrowFunction(initializer) ||
          isFunctionExpression(initializer) ||
          isClassExpression(initializer))
      )
    );
  };
  const bindings = new Map<string, string>();
  for (const declared of declarations) {
    if (!isIdentifier(declared.identifier))
      bindings.set(declared.name, getBindingName(declared.identifier));
  }
  const getName = (declared: Declared, kind: string) => {
    if (
      kind === "state variable" &&
      /^[\w$]+$/.test(declared.name) &&
      !/^\w*[A-Za-z]\w*$/.test(declared.name)
    ) {
      const taken = new Set(declarations.map((other) => other.name));
      const getRenamed = (): string => {
        const candidate = names.getFresh(declared.name);
        return taken.has(candidate) ? getRenamed() : candidate;
      };
      const renamed = getRenamed();
      bindings.set(renamed, declared.name);
      return renamed;
    }
    const name = (kind === "state variable" ? fieldNames : names).getFresh(declared.name);
    if (name !== declared.name) {
      throw new TlaTypeScriptError(
        `tla-ts can't name the ${kind} ${declared.name} in TLA+, which takes the name for its own`,
        declared.identifier,
      );
    }
    return name;
  };
  const variables = declarations.filter(isLet).map((declared) => {
    const symbol = getSymbol(declared.identifier);
    if (symbol === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't name the state variable ${declared.name}`,
        declared.declaration,
      );
    }
    return { name: getName(declared, "state variable"), symbol, declared };
  });
  const stateSymbols = new Set(variables.map((variable) => variable.symbol));
  const findWrittenState = (node: ts.Node, visited: Set<ts.Node>): ts.Identifier | undefined => {
    const written = getWritten(node);
    const root =
      written === undefined
        ? undefined
        : getWrittenRoots(written).find((candidate): candidate is ts.Identifier => {
            const symbol = isIdentifier(candidate) ? getSymbol(candidate) : undefined;
            return symbol !== undefined && stateSymbols.has(symbol);
          });
    if (root !== undefined) return root;
    if (isCallExpression(node)) {
      const helper = getTopLevelDeclaration(getSymbol(node.expression));
      if (helper !== undefined && !visited.has(helper)) {
        visited.add(helper);
        const found = findWrittenState(helper, visited);
        if (found !== undefined) return found;
      }
    }
    return ts.forEachChild(node, (child) => findWrittenState(child, visited));
  };
  const readsState = (node: ts.Node, visited: Set<ts.Node>): boolean => {
    if (isIdentifier(node)) {
      const symbol = getSymbol(node);
      if (symbol !== undefined && stateSymbols.has(symbol)) return true;
      if (
        (node.text === "exports" || node.text === "module") &&
        !(symbol?.declarations ?? []).some(
          (declaration) =>
            isVariableDeclaration(declaration) ||
            isParameter(declaration) ||
            isBindingElement(declaration) ||
            isFunctionDeclaration(declaration) ||
            isClassDeclaration(declaration),
        )
      ) {
        return true;
      }
      const declaration = getTopLevelDeclaration(symbol);
      if (declaration !== undefined && !visited.has(declaration)) {
        visited.add(declaration);
        if (readsState(declaration, visited)) return true;
      }
    }
    return ts.forEachChild(node, (child) => readsState(child, visited) || undefined) ?? false;
  };
  const helpers = declarations.filter((declared) => !isLet(declared));
  const commonJs = getCommonJsExports(sourceFile);
  const commonJsLocals = new Set(commonJs.locals.values());
  const listed = new Set([
    ...declarations.flatMap((declared) => {
      const symbol = getSymbol(declared.identifier);
      return commonJsLocals.has(declared.name) && symbol !== undefined ? [symbol] : [];
    }),
    ...sourceFile.statements.flatMap((statement) =>
      isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier === undefined &&
      statement.exportClause !== undefined &&
      isNamedExports(statement.exportClause)
        ? statement.exportClause.elements.flatMap((element) => {
            const local = element.isTypeOnly
              ? undefined
              : checker.getExportSpecifierLocalTargetSymbol(element);
            return local === undefined ? [] : [local];
          })
        : [],
    ),
    ...sourceFile.statements.flatMap((statement) => {
      const local =
        isExportAssignment(statement) &&
        statement.isExportEquals !== true &&
        isIdentifier(statement.expression)
          ? checker.getSymbolAtLocation(statement.expression)
          : undefined;
      return local === undefined ? [] : [local];
    }),
  ]);
  const getCalledSignature = (type: ts.Type, initializer?: ts.Expression) => {
    const signatures = type.getCallSignatures();
    if (signatures.length === 0) return undefined;
    const call = initializer === undefined ? undefined : skipCasts(initializer);
    const isDual =
      call !== undefined &&
      isCallExpression(call) &&
      /(^|\.)dual$/.test(call.expression.getText()) &&
      call.arguments.length === 2;
    const arity =
      isDual && isNumericLiteral(call.arguments[0]) ? Number(call.arguments[0].text) : undefined;
    const widest = signatures.reduce((found, signature) =>
      signature.getParameters().length > found.getParameters().length ? signature : found,
    );
    const value =
      arity === undefined
        ? widest
        : signatures.find((signature) => signature.getParameters().length === arity);
    if (value === undefined) return undefined;
    const shown = checker.signatureToString(value);
    const note = !isDual
      ? signatures.length === 1
        ? `its type's signature ${shown}`
        : `its signature ${shown}, of ${signatures.length}, which takes the most parameters`
      : arity !== undefined
        ? `its data-first signature ${shown}, which dual dispatches to by its arity, ${arity}`
        : `its signature ${shown}, which takes the most parameters, and which dual dispatches to by its predicate`;
    return { value, note, isArityDispatched: arity !== undefined };
  };
  const getPropertyExport = (exported: CommonJsFunction): Exported => ({
    name: exported.identifier.text,
    declaration: exported.node,
    identifier: exported.identifier,
    node: exported.node,
    body: exported.body,
    tags: getTags(exported.tagged),
    label: exported.label,
  });
  const isExportedDeclared = (declared: Declared) => {
    const symbol = getSymbol(declared.identifier);
    return (
      isExportAssignment(declared.declaration) ||
      (ts.getCombinedModifierFlags(declared.declaration) & ts.ModifierFlags.Export) !== 0 ||
      (symbol !== undefined && listed.has(symbol))
    );
  };
  const getExported = (declared: Declared): Exported[] => {
    const declaration = declared.declaration;
    const node = getCalledFunction(declaration);
    const statement = isVariableDeclaration(declaration) ? declaration.parent.parent : declaration;
    const statementTags = tags.get(statement) ?? getTags(statement);
    const initializer = isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    const type = isVariableDeclaration(declaration) ? declaration.type : undefined;
    const isHidden = initializer !== undefined && type !== undefined && isCast(initializer);
    if (node?.body !== undefined && !isHidden) {
      const isOverloaded =
        isFunctionDeclaration(node) &&
        (getSymbol(declared.identifier)?.declarations ?? []).some(
          (candidate) => isFunctionDeclaration(candidate) && candidate.body === undefined,
        );
      const overload = isOverloaded
        ? getCalledSignature(checker.getTypeAtLocation(declared.identifier))
        : undefined;
      const overloaded = overload?.value.getDeclaration();
      return overload === undefined || overloaded === undefined
        ? [{ ...declared, node, body: node.body, tags: statementTags }]
        : [
            {
              ...declared,
              node: overloaded,
              body: node.body,
              tags: statementTags,
              signature: overload,
            },
          ];
    }
    if (initializer === undefined) return [];
    if (type !== undefined && isFunctionTypeNode(type)) {
      return [{ ...declared, node: type, body: initializer, tags: statementTags }];
    }
    const aliased = skipCasts(initializer);
    const signature =
      type !== undefined
        ? getCalledSignature(checker.getTypeFromTypeNode(type), initializer)
        : isIdentifier(aliased) || isPropertyAccessExpression(aliased)
          ? getCalledSignature(checker.getTypeAtLocation(declared.identifier), initializer)
          : undefined;
    const called = signature?.value.getDeclaration();
    return signature !== undefined &&
      called !== undefined &&
      (type !== undefined ||
        ((isFunctionDeclaration(called) ||
          isMethodDeclaration(called) ||
          isArrowFunction(called) ||
          isFunctionExpression(called)) &&
          called.body !== undefined))
      ? [
          {
            ...declared,
            node: called,
            body: initializer,
            tags: statementTags,
            signature,
          },
        ]
      : [];
  };
  const boundExported = helpers.flatMap((declared) =>
    isExportedDeclared(declared) ? getExported(declared) : [],
  );
  // Node finds a module by its real path, from the real path of the file that imports it.
  const getPath = (file: ts.SourceFile) =>
    system.realpath(system.resolvePath(file.fileName)).replaceAll("\\", "/").split("/");
  const directory = getPath(sourceFile).slice(0, -1);
  const getSpecifier = (file: ts.SourceFile) => {
    const target = getPath(file);
    const shared = directory.findIndex((part, position) => target[position] !== part);
    const common = shared === -1 ? directory.length : shared;
    const steps = directory.length - common;
    return `${steps === 0 ? "./" : "../".repeat(steps)}${target.slice(common).join("/")}`;
  };
  const moduleExports = createModuleExports(checker);
  const getReexported = (
    file: ts.SourceFile,
    path: readonly string[],
    namespaces: readonly ts.SourceFile[],
  ): Exported[] =>
    moduleExports.getExportedNames(file).flatMap((name) => {
      const resolution = moduleExports.resolveExport(file, name);
      if (resolution?.kind === "namespace") {
        return namespaces.includes(resolution.file)
          ? []
          : getReexported(resolution.file, [...path, name], [...namespaces, resolution.file]);
      }
      if (
        resolution?.kind !== "binding" ||
        resolution.file === sourceFile ||
        resolution.file.isDeclarationFile
      ) {
        return [];
      }
      const local = resolution.local;
      return resolution.file.statements
        .flatMap(getDeclared)
        .filter((declared) => declared.name === local)
        .flatMap(getExported)
        .map((definition) => ({
          ...definition,
          name: [...path, name].join("."),
          imported: {
            file: resolution.file,
            name: resolution.name,
            path: [...path, name].join("."),
          },
        }));
    });
  const reexported = getReexported(sourceFile, [], [sourceFile]);
  const exported = [
    ...boundExported,
    ...reexported,
    ...Array.from(commonJs.functions.values(), getPropertyExport),
  ];
  const boundDeclarations = new Set(boundExported.map((definition) => definition.declaration));
  const unplainExported = helpers.flatMap((declared) => {
    const found = getAnyFunction(declared.declaration);
    return found?.body !== undefined &&
      found.asteriskToken !== undefined &&
      !boundDeclarations.has(declared.declaration) &&
      isExportedDeclared(declared)
      ? [{ name: declared.name, node: found }]
      : [];
  });
  const getCalleeNames = (definition: Exported) => [
    ...(isIdentifier(definition.identifier) ? [definition.identifier.text] : []),
    ...(definition.node.name !== undefined && isIdentifier(definition.node.name)
      ? [definition.node.name.text]
      : []),
  ];
  const calleeNames = new Map(
    exported.map((definition) => [definition, new Set(getCalleeNames(definition))]),
  );
  const findCallSites = createCallSiteFinder(
    program,
    source,
    program.sourceFile.fileName,
    new Set(exported.flatMap(getCalleeNames)),
    library,
    system,
  );
  const getExportName = (base: string): string => {
    const name = names.getFresh(base);
    return localNames.has(name) ? getExportName(base) : name;
  };
  const imported = new Map<
    string,
    { specifier: string; name: string; path: string; node: Exported["node"]; statement: ts.Node }
  >();
  for (const definition of exported) {
    const name = getExportName(definition.name);
    if (definition.imported !== undefined) {
      const binding = `$tlaTsExport${imported.size}`;
      bindings.set(name, binding);
      imported.set(binding, {
        specifier: getSpecifier(definition.imported.file),
        name: definition.imported.name,
        path: definition.imported.path,
        node: definition.node,
        statement: isVariableDeclaration(definition.declaration)
          ? definition.declaration.parent.parent
          : definition.declaration,
      });
    } else if (name !== definition.name) bindings.set(name, definition.name);
    definition.name = name;
  }
  const getTag = (definition: Exported) =>
    [...definition.tags.keys()].find((candidate) => VALUE_TAGS.has(candidate));

  const findDomains = (
    types: readonly ts.Type[],
    nodes: readonly (ts.TypeNode | undefined)[],
    mask: number,
    fieldSearch: FieldSearch = {},
  ) => {
    let found = RUNGS.map((): Domain[] | Infinite => NO_DOMAINS);
    for (let position = 0; position < types.length; position++) {
      const listing = getRungMask(mask, (index) => Array.isArray(found[index]));
      if (listing === 0) break;
      const domains = findSizedDomain(types[position], listing, {
        node: nodes[position],
        isHeldOptional: fieldSearch.isHeldOptional?.(position),
        isMethod: fieldSearch.isMethod,
      });
      const previous = found;
      found = mapRungs(mask, [previous, domains], (index) => {
        const before = previous[index];
        if (!Array.isArray(before)) return before;
        const domain = domains[index];
        return isUnlisted(domain) ? domain : [...before, domain];
      });
    }
    return found;
  };
  const getLiteral = (type: ts.Type): string | undefined => {
    if (type.isStringLiteral()) return formatString(type.value);
    if (type.isNumberLiteral()) return isTlcInteger(type.value) ? String(type.value) : undefined;
    if (type.flags & ts.TypeFlags.BooleanLiteral) {
      return checker.typeToString(type) === "true" ? "TRUE" : "FALSE";
    }
    if (type.flags & ts.TypeFlags.Null) return "Null";
    if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return "Undefined";
    return undefined;
  };
  const getLiteralRank = (type: ts.Type) => {
    const rank = FIRST_LITERALS.indexOf(getLiteral(type) ?? "");
    if (rank !== -1) return rank;
    return type.isNumberLiteral() ? FIRST_LITERALS.length : FIRST_LITERALS.length + 1;
  };
  const getConstraint = (type: ts.Type) => {
    const constraint = checker.getBaseConstraintOfType(type);
    return constraint === undefined || constraint.flags & ts.TypeFlags.Unknown
      ? undefined
      : constraint;
  };
  const getCallback = (type: ts.Type) => {
    const signatures = type.getCallSignatures();
    return signatures.length === 1 &&
      type.getConstructSignatures().length === 0 &&
      type.getProperties().length === 0
      ? signatures[0]
      : undefined;
  };
  const getShape = (type: ts.Type, outer: readonly ts.Type[] = []): Shape | undefined => {
    if (outer.includes(type))
      return { kind: "function", keys: { kind: "string" }, values: new Map() };
    const getInner = (inner: ts.Type) => getShape(inner, [...outer, type]);
    const substituted = getSubstitution(type);
    if (substituted !== undefined && substituted !== type) return getInner(substituted);
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = getConstraint(type);
      return constraint === undefined ? { kind: "number" } : getInner(constraint);
    }
    if (getCallback(type) !== undefined) {
      return { kind: "function", keys: { kind: "string" }, values: new Map() };
    }
    if (type.isUnion()) return unifyMemberShapes(type.types, getInner);
    if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null)) {
      return { kind: "model" };
    }
    if (type.flags & ts.TypeFlags.BooleanLike) return { kind: "boolean" };
    if (type.flags & ts.TypeFlags.NumberLike) return { kind: "number" };
    if (type.flags & ts.TypeFlags.BigIntLike) return { kind: "bigint" };
    if (type.flags & ts.TypeFlags.StringLike) return { kind: "string" };
    const typeArguments = isTypeReference(type) ? checker.getTypeArguments(type) : [];
    if (isSetType(type)) {
      const rest = getInner(typeArguments[0]);
      return rest && { kind: "set", rest };
    }
    if (isMapType(type)) {
      const [keys, rest] = typeArguments.map(getInner);
      return keys && rest && { kind: "function", keys, rest };
    }
    if (checker.isArrayType(type) || getTypeName(type) === "Iterable") {
      const rest = getInner(typeArguments[0]);
      return rest && { kind: "function", keys: { kind: "number" }, rest };
    }
    const properties = checker.isTupleType(type)
      ? typeArguments.map((inner, position) => ({ key: String(position), type: inner }))
      : type.getProperties().map((property) => ({
          key: property.name,
          type: checker.getTypeOfSymbol(property),
        }));
    const shapes: Shape[] = [];
    for (const property of properties) {
      const shape = getInner(property.type);
      if (shape === undefined) return undefined;
      shapes.push(shape);
    }
    return {
      kind: "function",
      keys: {
        kind:
          checker.isTupleType(type) || properties.every((property) => isNumericKey(property.key))
            ? "number"
            : "string",
      },
      values: new Map(
        properties.map((property, position) => [property.key, shapes[position]] as const),
      ),
    };
  };
  const unifyShapes = (left: Shape, right: Shape): Shape | undefined => {
    if (left.kind === "model") return right;
    if (right.kind === "model") return left;
    if (left.kind !== right.kind) return undefined;
    if (left.kind !== "set" && left.kind !== "function") return left;
    const unifyPart = (leftPart: Shape | undefined, rightPart: Shape | undefined) =>
      leftPart === undefined || rightPart === undefined
        ? { shape: leftPart ?? rightPart }
        : { shape: unifyShapes(leftPart, rightPart), isConflict: true };
    const keys = unifyPart(left.keys, right.keys);
    const rest = unifyPart(left.rest, right.rest);
    const fields = [...new Set([...(left.values?.keys() ?? []), ...(right.values?.keys() ?? [])])];
    const values = fields.map((field) => ({
      field,
      ...unifyPart(left.values?.get(field) ?? left.rest, right.values?.get(field) ?? right.rest),
    }));
    return [keys, rest, ...values].some(
      (part) => part.isConflict === true && part.shape === undefined,
    )
      ? undefined
      : {
          kind: left.kind,
          keys: keys.shape,
          rest: rest.shape,
          values: new Map(
            values.flatMap((value) =>
              value.shape === undefined ? [] : [[value.field, value.shape] as const],
            ),
          ),
        };
  };
  const unifyMemberShapes = (
    members: readonly ts.Type[],
    getMemberShape: (member: ts.Type) => Shape | undefined,
  ) => {
    let shape = getMemberShape(members[0]);
    for (let position = 1; shape !== undefined && position < members.length; position++) {
      const memberShape = getMemberShape(members[position]);
      shape = memberShape && unifyShapes(shape, memberShape);
    }
    return shape;
  };
  const printer: NodePrinter = ts.createPrinter({ removeComments: true });
  const printNode = (node: ts.Node) =>
    // HACK: printNode's type asks for a source file, but typeToString prints with none.
    printer.printNode(ts.EmitHint.Unspecified, node, undefined);
  const getMemberRank = (node: ts.TypeNode) => {
    const rank = INTRINSICS.findIndex((intrinsic) => intrinsic.keyword === node.kind);
    if (rank !== -1) return rank;
    return isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword
      ? INTRINSICS.length + 1
      : node.kind === ts.SyntaxKind.UndefinedKeyword
        ? INTRINSICS.length + 2
        : INTRINSICS.length;
  };
  const sortUnions = (context: ts.TransformationContext) => (root: ts.TypeNode) => {
    const visit = (node: ts.Node): ts.Node => {
      const visited = ts.visitEachChild(node, visit, context);
      if (!isUnionTypeNode(visited)) return visited;
      const ranked = visited.types.map((member) => ({ member, rank: getMemberRank(member) }));
      const members = ranked
        .map((inner) => ({
          ...inner,
          text: ranked.some((other) => other !== inner && other.rank === inner.rank)
            ? printNode(inner.member)
            : "",
        }))
        .toSorted((left, right) => left.rank - right.rank || compareNames(left.text, right.text));
      return context.factory.updateUnionTypeNode(
        visited,
        context.factory.createNodeArray(members.map((inner) => inner.member)),
      );
    };
    return ts.visitNode(root, visit, isTypeNode);
  };
  const printType = (type: ts.Type) => {
    const node = checker.typeToTypeNode(
      type,
      undefined,
      ts.NodeBuilderFlags.AllowUniqueESSymbolType |
        ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope |
        ts.NodeBuilderFlags.IgnoreErrors |
        ts.NodeBuilderFlags.NoTruncation,
    );
    if (node === undefined) return checker.typeToString(type);
    const text = printNode(
      hasUnionNode(node) ? ts.transform(node, [sortUnions]).transformed[0] : node,
    );
    return program.options.noErrorTruncation === true || text.length < MOST_TYPE_CHARACTERS
      ? text
      : `${text.slice(0, MOST_TYPE_CHARACTERS - 3)}...`;
  };
  const getInfinite = (type: ts.Type, reason: string): Infinite => ({
    type,
    reason: `isn't finite: ${reason}`,
  });
  const getMessage = (infinite: Infinite) =>
    infinite.type === undefined
      ? infinite.reason
      : `${printType(infinite.type)} ${infinite.reason}`;
  let rung = RUNGS[0];
  let numberRung = 0;
  let isSampling = true;
  let eagerRung = 0;
  let unsureRungs = 0;
  const getArrayDomain = (element: Domain, shortest: number, index: number): Domain => {
    const length = getBoundName("length");
    return {
      text: `UNION {[1..${length} -> (${element.text})] : ${length} \\in ${shortest}..${RUNGS[index].length}}`,
      size: Array.from(
        { length: RUNGS[index].length + 1 - shortest },
        (_value, count) => element.size ** (shortest + count),
      ).reduce((sum, count) => sum + count, 0),
    };
  };
  const domainFrames: DomainFrame[] = [];
  const domainEffects: DomainEffect[] = [];
  const domainRows = new Map<ts.Type, DomainRowTree[]>();
  const readIds = new Map<ts.Type, number>();
  const getReadId = (read: ts.Type) => {
    const known = readIds.get(read);
    if (known !== undefined) return known;
    readIds.set(read, readIds.size);
    return readIds.size - 1;
  };
  const keyIds = new Map<ExpansionKey, number>();
  const getKeyId = (key: ExpansionKey) => {
    const known = keyIds.get(key);
    if (known !== undefined) return known;
    keyIds.set(key, keyIds.size);
    return keyIds.size - 1;
  };
  const rowReadTypes: ts.Type[] = [];
  const rowReadSubstitutions: (ts.Type | undefined)[] = [];
  let rowIds = new Int32Array(1024);
  let rowIdsLength = 0;
  const appendIds = (ids: Set<number>) => {
    if (rowIdsLength + ids.size > rowIds.length) {
      const grown = new Int32Array(Math.max(rowIds.length * 2, rowIdsLength + ids.size));
      grown.set(rowIds);
      rowIds = grown;
    }
    const start = rowIdsLength;
    for (const id of ids) rowIds[rowIdsLength++] = id;
    rowIds.subarray(start, rowIdsLength).sort();
  };
  let domainOrder = 0;
  const addEffect = (effect: DomainEffect) => {
    if (domainFrames.length > 0) domainEffects.push(effect);
  };
  const boundPrefixes: string[] = [];
  const boundIndexes: number[] = [];
  // State fields have a separate namespace, but the model rewriter
  // recognizes state reads by name even inside domain comprehensions.
  const declaredNames = new Set(declarations.map((entry) => entry.name));
  const reserveBoundName = (prefix: string) => {
    boundPrefixes.push(prefix);
    let index = names.getFreshIndex(prefix);
    while (declaredNames.has(getFreshName(prefix, index))) index = names.getFreshIndex(prefix);
    boundIndexes.push(index);
  };
  const markBoundName = (id: number) => `${NAME_MARK}${id}${NAME_MARK}`;
  const getBoundName = (prefix: string) => {
    const id = boundPrefixes.length;
    reserveBoundName(prefix);
    return markBoundName(id);
  };
  const copyBoundNames = (text: string, offset: number) =>
    replaceTokens(text, NAME_MARK, (token) => markBoundName(Number(token.slice(1, -1)) + offset));
  const writeBoundNames = (text: string) =>
    replaceTokens(text, NAME_MARK, (token) => {
      const id = Number(token.slice(1, -1));
      const firstName = boundPrefixes.length - boundIndexes.length;
      return getFreshName(boundPrefixes[id], boundIndexes[id - firstName]);
    });
  const assumed = RUNGS.map(() => new Set<string>());
  const addAssumed = (group: number, note: string) => {
    for (let index = 0; index < RUNGS.length; index++) {
      if (group & (1 << index)) assumed[index].add(note);
    }
    addEffect({ kind: "note", group, note });
  };
  const addUnsure = (group: number) => {
    unsureRungs |= group;
    addEffect({ kind: "unsure", group });
  };
  const isMissing = (type: ts.Type) =>
    program.options.exactOptionalPropertyTypes === true &&
    (type.flags & ts.TypeFlags.Undefined) !== 0 &&
    type !== checker.getUndefinedType();
  const getReferenced = (name: ts.EntityName) => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };
  const getWrittenNode = (node: ts.TypeNode): ts.TypeNode => {
    if (isParenthesizedTypeNode(node)) return getWrittenNode(node.type);
    const declaration = isTypeReferenceNode(node)
      ? getReferenced(node.typeName)?.declarations?.find(isTypeAliasDeclaration)
      : undefined;
    return declaration === undefined || declaration.typeParameters !== undefined
      ? node
      : getWrittenNode(declaration.type);
  };
  const findWrittenNode = (type: ts.Type, node: ts.TypeNode | undefined) => {
    const declaration =
      type.aliasTypeArguments === undefined
        ? type.aliasSymbol?.declarations?.find(isTypeAliasDeclaration)
        : undefined;
    const written = declaration?.type ?? node;
    return written === undefined ? undefined : getWrittenNode(written);
  };
  const getWrittenMembers = (node: ts.TypeNode): WrittenMember[][] => {
    const written = getWrittenNode(node);
    if (isUnionTypeNode(written)) return written.types.flatMap(getWrittenMembers);
    const type = checker.getTypeFromTypeNode(written);
    return [
      type.isUnion() ? type.types.map((member) => ({ type: member })) : [{ type, node: written }],
    ];
  };
  const getArgumentNodes = (type: ts.Type, node: ts.TypeNode | undefined) => {
    const written = findWrittenNode(type, node);
    if (written === undefined || checker.getTypeFromTypeNode(written) !== type) return [];
    const inner =
      isTypeOperatorNode(written) && written.operator === ts.SyntaxKind.ReadonlyKeyword
        ? written.type
        : written;
    if (isArrayTypeNode(inner)) return [inner.elementType];
    if (isTupleTypeNode(inner)) {
      return inner.elements.map((element) =>
        isNamedTupleMember(element) ? element.type : element,
      );
    }
    return isTypeReferenceNode(inner) &&
      ((getReferenced(inner.typeName)?.flags ?? 0) & ts.SymbolFlags.TypeAlias) === 0
      ? (inner.typeArguments ?? [])
      : [];
  };
  const findWrittenKeys = (type: ts.Type, node: ts.TypeNode | undefined) => {
    const written = node === undefined ? undefined : getWrittenNode(node);
    const argumentNodes =
      written !== undefined &&
      isTypeReferenceNode(written) &&
      type.aliasSymbol !== undefined &&
      getReferenced(written.typeName) === type.aliasSymbol
        ? (written.typeArguments ?? [])
        : (type.aliasTypeArguments ?? []).map((argument) => findWrittenNode(argument, undefined));
    const constraint = type.getSymbol()?.declarations?.find(isMappedTypeNode)
      ?.typeParameter.constraint;
    const innerNames = type.getProperties().map((property) => property.name);
    return [constraint, ...argumentNodes]
      .flatMap((candidate) =>
        candidate === undefined
          ? []
          : [
              getWrittenMembers(candidate).map((members) =>
                members.flatMap((member) =>
                  member.type.isStringLiteral() || member.type.isNumberLiteral()
                    ? [String(member.type.value)]
                    : [],
                ),
              ),
            ],
      )
      .find((keys) => innerNames.every((name) => keys.some((place) => place.includes(name))));
  };
  const getTarget = (type: ts.Type) => type.aliasSymbol ?? type.getSymbol();
  const getOwnTargets = (type: ts.Type) => [
    getTarget(type),
    ...(isTypeReference(type) ? [type.target.getSymbol()] : []),
  ];
  const getTypeArguments = (type: ts.Type) =>
    type.aliasTypeArguments ?? (isTypeReference(type) ? checker.getTypeArguments(type) : []);
  const isSameExpansion = (left: ts.Type, right: ts.Type): boolean => {
    if (left === right) return true;
    if (left.flags & right.flags & ts.TypeFlags.TypeParameter) {
      return left.getSymbol() === right.getSymbol();
    }
    const leftArguments = getTypeArguments(left);
    const rightArguments = getTypeArguments(right);
    return (
      leftArguments.length > 0 &&
      leftArguments.length === rightArguments.length &&
      getTarget(left) === getTarget(right) &&
      leftArguments.every((argument, index) => isSameExpansion(argument, rightArguments[index]))
    );
  };
  const getSpreadLists = (name: string, type: ts.Type): ConstructorParameter[][] => {
    const spread = type.flags & ts.TypeFlags.TypeParameter ? getConstraint(type) : type;
    if (spread === undefined) return [];
    return (spread.isUnion() ? spread.types : [spread]).flatMap((member) => {
      if (!isTypeReference(member) || !isTupleTarget(member.target)) {
        return member.flags & ts.TypeFlags.Any || checker.isArrayType(member) ? [[]] : [];
      }
      const target = member.target;
      return checker.getTypeArguments(member).reduce<ConstructorParameter[][]>(
        (lists, element, index) => {
          const flag = target.elementFlags[index];
          if (flag & ts.ElementFlags.Rest) return lists;
          if (flag & ts.ElementFlags.Variadic) {
            const spreads = getSpreadLists(name, element);
            return lists.flatMap((list) => spreads.map((inner) => [...list, ...inner]));
          }
          const declaration = target.labeledElementDeclarations?.[index];
          const parameter = {
            name:
              declaration !== undefined && isIdentifier(declaration.name)
                ? declaration.name.text
                : `${name}_${index}`,
            type: element,
            node: declaration?.type,
            isOptional: (flag & ts.ElementFlags.Optional) !== 0,
          };
          return lists.map((list) => [...list, parameter]);
        },
        [[]],
      );
    });
  };
  const getArgumentLists = (parameters: readonly DeclaredParameter[]) => {
    const declared = parameters.map((parameter) => ({
      name: parameter.name,
      type: parameter.type,
      node: parameter.node,
      isOptional: parameter.isOptional,
    }));
    const rest = parameters.at(-1);
    return rest?.isRest === true
      ? getSpreadLists(rest.name, rest.type).map((spread) => [...declared.slice(0, -1), ...spread])
      : [declared];
  };
  const getCandidates = (path: readonly string[], symbol: ts.Symbol): Constructor[] => {
    const value = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    if ((value.flags & ts.SymbolFlags.Value) === 0 || path.length > MOST_PATH_LENGTH) return [];
    const type = checker.getTypeOfSymbol(value);
    const fromSignature = (signature: ts.Signature, isNew: boolean): Constructor[] =>
      getArgumentLists(
        signature.getParameters().map((parameter) => {
          const declaration = parameter.valueDeclaration;
          const node =
            declaration !== undefined && isParameter(declaration) ? declaration : undefined;
          return {
            name: parameter.name,
            type: checker.getTypeOfSymbol(parameter),
            node: node?.type,
            isRest: node?.dotDotDotToken !== undefined,
            isOptional: node !== undefined && checker.isOptionalParameter(node),
          };
        }),
      ).map((parameters) => ({
        path,
        isNew,
        parameters,
        returned: signature.getReturnType(),
        typeParameters: signature.getTypeParameters() ?? [],
        runner: undefined,
      }));
    const constructSignatures = type.getConstructSignatures();
    return [
      ...type.getCallSignatures().flatMap((signature) => fromSignature(signature, false)),
      ...constructSignatures.flatMap((signature) => fromSignature(signature, true)),
      ...(constructSignatures.length === 0
        ? []
        : type
            .getProperties()
            .filter((property) => property.name !== "prototype")
            .flatMap((property) => getCandidates([...path, property.name], property))),
    ];
  };
  const getConstructorGroups = () => {
    const own = [
      ...exported.flatMap((definition): Constructor[] => {
        const returned = getReturnType(definition);
        const signature =
          definition.signature?.value ?? checker.getSignatureFromDeclaration(definition.node);
        return returned === undefined
          ? []
          : getArgumentLists(
              getParameters(definition).map((parameter) => ({
                name: parameter.name,
                type: parameter.type,
                node: parameter.node.type,
                isRest: parameter.node.dotDotDotToken !== undefined,
                isOptional: checker.isOptionalParameter(parameter.node),
              })),
            ).map((parameters) => ({
              path: [getBindingName(definition.identifier)],
              isNew: false,
              parameters,
              returned,
              typeParameters: signature?.getTypeParameters() ?? [],
              runner: undefined,
            }));
      }),
      ...sourceFile.statements.flatMap((statement) => {
        const symbol =
          isClassDeclaration(statement) &&
          statement.name !== undefined &&
          (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export) !== 0
            ? getSymbol(statement.name)
            : undefined;
        return symbol === undefined ? [] : getCandidates([symbol.name], symbol);
      }),
    ];
    const bound = new Set(
      compiled.statements.flatMap((statement) => {
        const clause = isImportDeclaration(statement) ? statement.importClause : undefined;
        const importBindings = clause?.namedBindings;
        return [
          ...(clause?.name === undefined ? [] : [clause.name.text]),
          ...(importBindings === undefined
            ? []
            : isNamespaceImport(importBindings)
              ? [importBindings.name.text]
              : importBindings.elements.map((element) => element.name.text)),
        ];
      }),
    );
    const statementImports = sourceFile.statements.map((statement) => {
      const clause = isImportDeclaration(statement) ? statement.importClause : undefined;
      if (clause === undefined || clause.isTypeOnly) return [];
      const importBindings = clause.namedBindings;
      const named =
        importBindings !== undefined && isNamedImports(importBindings)
          ? importBindings.elements
              .filter((element) => !element.isTypeOnly && bound.has(element.name.text))
              .map((element) => element.name)
          : [];
      const module =
        importBindings !== undefined &&
        isNamespaceImport(importBindings) &&
        bound.has(importBindings.name.text)
          ? getSymbol(importBindings.name)
          : undefined;
      const members =
        module === undefined
          ? []
          : checker
              .getExportsOfModule(checker.getAliasedSymbol(module))
              .toSorted((left, right) => getPosition(left) - getPosition(right))
              .flatMap((member) => getCandidates([module.name, member.name], member));
      return [
        ...[
          ...(clause.name === undefined || !bound.has(clause.name.text) ? [] : [clause.name]),
          ...named,
        ].flatMap((name) => {
          const symbol = getSymbol(name);
          return symbol === undefined ? [] : getCandidates([name.text], symbol);
        }),
        ...members,
      ];
    });
    const getImported = (file: ts.SourceFile, isTypeIncluded: boolean) =>
      file.statements.flatMap((statement) => {
        const specifier =
          (isImportDeclaration(statement) &&
            (isTypeIncluded || statement.importClause?.isTypeOnly !== true)) ||
          (isExportDeclaration(statement) && (isTypeIncluded || !statement.isTypeOnly))
            ? statement.moduleSpecifier
            : undefined;
        const declaration =
          specifier !== undefined && isStringLiteral(specifier) && /^\.\.?\//.test(specifier.text)
            ? checker.getSymbolAtLocation(specifier)?.valueDeclaration
            : undefined;
        return declaration !== undefined &&
          isSourceFile(declaration) &&
          !declaration.isDeclarationFile
          ? [declaration]
          : [];
      });
    const reached: ts.SourceFile[] = [];
    const visit = (file: ts.SourceFile, isTypeIncluded: boolean) => {
      for (const target of getImported(file, isTypeIncluded)) {
        if (target !== sourceFile && !reached.includes(target)) reached.push(target);
      }
    };
    visit(sourceFile, false);
    for (const file of reached) visit(file, false);
    const loaded = reached.length;
    visit(sourceFile, true);
    for (const file of reached) visit(file, true);
    const valueImports = new Map(reached.map((file) => [file, getImported(file, false)]));
    const loaders = new Set([sourceFile]);
    let isGrowing = true;
    while (isGrowing) {
      isGrowing = false;
      for (const [importer, targets] of valueImports) {
        if (!loaders.has(importer) && targets.some((target) => loaders.has(target))) {
          loaders.add(importer);
          isGrowing = true;
        }
      }
    }
    const importable = reached.filter((file, index) => index < loaded || !loaders.has(file));
    const modules = importable.map((file, index) => {
      const module = { binding: `$tlaTsModule${index}`, specifier: getSpecifier(file) };
      const symbol = checker.getSymbolAtLocation(file);
      return (symbol === undefined ? [] : checker.getExportsOfModule(symbol))
        .filter(
          (member) =>
            index < loaded ||
            ((member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member)
              .flags &
              ts.SymbolFlags.Class) !==
              0,
        )
        .toSorted((left, right) => getPosition(left) - getPosition(right))
        .flatMap((member) =>
          getCandidates([member.name], member).map((constructor) => ({ ...constructor, module })),
        );
    });
    const groups = [own, ...statementImports, ...modules];
    const runners = [own, ...statementImports].flat().filter((constructor) => {
      const parameter = constructor.parameters.at(0);
      return (
        !constructor.isNew &&
        constructor.parameters.length === 1 &&
        parameter !== undefined &&
        constructor.typeParameters.includes(constructor.returned) &&
        getTypeArguments(parameter.type).at(0) === constructor.returned
      );
    });
    const getRun = (constructor: Constructor): Constructor[] => {
      const given = getTypeArguments(constructor.returned);
      const runner = runners.find((candidate) => {
        const taken = candidate.parameters[0].type;
        return (
          getTarget(taken) === getTarget(constructor.returned) &&
          getTypeArguments(taken).length === given.length &&
          getTypeArguments(taken).every(
            (argument, position) =>
              candidate.typeParameters.includes(argument) ||
              checker.isTypeAssignableTo(given[position], argument),
          )
        );
      });
      return runner === undefined || given.length === 0
        ? []
        : [{ ...constructor, returned: given[0], runner: runner.path }];
    };
    return groups.map((group) => [...group, ...group.flatMap(getRun)]);
  };
  const getPosition = (symbol: ts.Symbol) => {
    const declaration = (
      symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    ).declarations?.[0];
    return declaration === undefined ? 0 : declaration.getStart();
  };
  const getListed = (type: ts.Type) => {
    const seen = new Set<ts.Type>();
    let current = type;
    while (
      (current.flags & ts.TypeFlags.TypeParameter || isNoInferType(current)) &&
      !seen.has(current)
    ) {
      seen.add(current);
      const substituted = getSubstitution(current);
      if (substituted === undefined) return getConstraint(current) ?? current;
      current = substituted;
    }
    return current;
  };
  const getInstantiation = (constructor: Constructor, type: ts.Type) => {
    const returned = constructor.returned;
    const given =
      getTarget(returned) === getTarget(type)
        ? getTypeArguments(returned)
        : isTypeReference(returned) && returned.target.getSymbol() === getTarget(type)
          ? checker.getTypeArguments(returned)
          : undefined;
    if (given === undefined) {
      return checker.isTypeAssignableTo(returned, type) ? new Map<ts.Type, ts.Type>() : undefined;
    }
    const wanted = getTypeArguments(type);
    if (given.length !== wanted.length) return undefined;
    const declared = (getTarget(type)?.declarations ?? []).flatMap((declaration) =>
      isInterfaceDeclaration(declaration) ||
      isTypeAliasDeclaration(declaration) ||
      isClassDeclaration(declaration)
        ? [declaration.typeParameters ?? []]
        : [],
    )[0];
    const isIn = (position: number) => {
      const parameter = declared?.[position];
      return parameter !== undefined && hasModifier(parameter, ts.SyntaxKind.InKeyword);
    };
    return given.reduce<Map<ts.Type, ts.Type> | undefined>((instantiation, argument, position) => {
      if (instantiation === undefined) return undefined;
      const target = wanted[position];
      if (!constructor.typeParameters.includes(argument)) {
        const targetListed = getListed(target);
        return checker.isTypeAssignableTo(argument, targetListed) &&
          (!isIn(position) || checker.isTypeAssignableTo(targetListed, argument))
          ? instantiation
          : undefined;
      }
      const known = instantiation.get(argument);
      const constraint = getConstraint(argument);
      return (constraint === undefined ||
        checker.isTypeAssignableTo(getListed(target), constraint)) &&
        (known === undefined || known === target)
        ? new Map([...instantiation, [argument, target]])
        : undefined;
    }, new Map());
  };
  const constructing: ts.Type[] = [];
  const constructingTargetIds: number[] = [];
  let isRunAllowed = true;
  const expanding: ts.Type[] = [];
  const expandingKeys: ExpansionKey[] = [];
  const expandingKeyIds: number[] = [];
  const expandingTargetIds: number[] = [];
  const expandingByKey = new Map<ExpansionKey, ts.Type[]>();
  const getExpansionKey = (type: ts.Type) =>
    type.flags & ts.TypeFlags.TypeParameter
      ? type.getSymbol()
      : getTypeArguments(type).length > 0
        ? getTarget(type)
        : type;
  const enterExpansion = (key: ExpansionKey, type: ts.Type) => {
    expanding.push(type);
    expandingKeys.push(key);
    expandingKeyIds.push(getKeyId(key));
    expandingTargetIds.push(getKeyId(getTarget(type)));
    const same = expandingByKey.get(key) ?? [];
    if (same.length === 0) expandingByKey.set(key, same);
    same.push(type);
    return same;
  };
  const leaveExpansion = (key: ExpansionKey, same: ts.Type[]) => {
    expanding.pop();
    expandingKeys.pop();
    expandingKeyIds.pop();
    expandingTargetIds.pop();
    same.pop();
    if (same.length === 0) expandingByKey.delete(key);
  };
  const substitutions = new Map<ts.Type, Substitution>();
  const getSubstitution = (type: ts.Type): ts.Type | undefined => {
    if (isNoInferType(type)) {
      return getSubstitution(type.baseType) ?? type.baseType;
    }
    const substitution = substitutions.get(type);
    const frame = domainFrames.at(-1);
    if (
      frame !== undefined &&
      type.flags & ts.TypeFlags.TypeParameter &&
      (substitution === undefined || domainFrames.length - 1 >= substitution.level)
    ) {
      frame.reads.set(type, substitution);
    }
    return substitution?.type;
  };
  const markOuterFrames = (expandingIndex: number, constructingIndex: number) => {
    for (let index = domainFrames.length - 1; index >= 0; index--) {
      const frame = domainFrames[index];
      if (
        (expandingIndex === -1 || expandingIndex >= frame.expandingDepth) &&
        (constructingIndex === -1 || constructingIndex >= frame.constructingDepth)
      ) {
        return;
      }
      frame.isOuter = true;
    }
  };
  const readConstructedCut = (symbol: ts.Symbol | undefined) => {
    const frame = domainFrames[domainFrames.length - 1];
    const depth = constructing.length;
    if (depth >= MOST_CONSTRUCTED_DEPTH) {
      frame.leastConstructingCut = Math.min(frame.leastConstructingCut, depth);
    } else {
      frame.mostConstructing = Math.max(frame.mostConstructing, depth);
    }
    if (symbol === undefined) return;
    frame.targets.add(getKeyId(symbol));
    markOuterFrames(
      expanding.findIndex((inner) => getTarget(inner) === symbol),
      constructing.findIndex((inner) => getTarget(inner) === symbol),
    );
  };
  const readListedCut = (key: ExpansionKey) => {
    const frame = domainFrames.at(-1);
    if (frame === undefined) return;
    const depth = expanding.length;
    if (depth >= MOST_NESTED_TYPES) {
      frame.leastExpandingCut = Math.min(frame.leastExpandingCut, depth);
    } else {
      frame.mostExpanding = Math.max(frame.mostExpanding, depth);
    }
    frame.keys.add(getKeyId(key));
    markOuterFrames(expandingKeys.indexOf(key), -1);
  };
  const constructors = new Map<string, Constructor>();
  const keyedFields = new Map<string, Map<string, string[]>>();
  const getFieldBase = (constructor: Constructor) =>
    `${constructor.isNew ? "new_" : ""}${[...(constructor.runner ?? []), ...constructor.path].join("_")}`;
  const isSameConstructor = (
    known: Constructor | undefined,
    constructor: Constructor,
  ): known is Constructor =>
    known !== undefined &&
    known.parameters.length === constructor.parameters.length &&
    known.parameters.every(
      (parameter, index) => parameter.type === constructor.parameters[index].type,
    ) &&
    known.isNew === constructor.isNew &&
    known.module?.binding === constructor.module?.binding &&
    known.path.join(".") === constructor.path.join(".") &&
    known.runner?.join(".") === constructor.runner?.join(".");
  const getField = (constructor: Constructor, domains: readonly Domain[]) => {
    const base = getFieldBase(constructor);
    const domainKey = getDomainKey(
      parseModule(
        `---- MODULE Field ----\nField == <<${domains.map((domain) => writeBoundNames(domain.text)).join(", ")}>>\n====`,
      ).definitions,
    );
    const keyed = keyedFields.get(domainKey);
    const getFree = (count: number): string => {
      const field = count === 0 ? base : `${base}_${count}`;
      const known = constructors.get(field);
      return known === undefined ||
        (keyed !== undefined &&
          [...keyed.values()].some((fields) => fields.includes(field)) &&
          isSameConstructor(known, constructor))
        ? field
        : getFree(count + 1);
    };
    const fields = keyed?.get(base);
    let match: string | undefined;
    for (const inner of fields ?? []) {
      if (isSameConstructor(constructors.get(inner), constructor)) {
        match = inner;
        break;
      }
    }
    const field = match ?? getFree(0);
    if (!constructors.has(field)) {
      if (fields !== undefined) fields.push(field);
      else if (keyed !== undefined) keyed.set(base, [field]);
      else keyedFields.set(domainKey, new Map([[base, [field]]]));
    }
    constructors.set(field, constructor);
    return field;
  };
  const deferredFields = RUNGS.map((): DeferredField[] => []);
  const fieldBases = new Map<string, string>();
  const resolvedFields = new Map<string, string>();
  const getRungField = (constructor: Constructor, domains: readonly Domain[], group: number) => {
    const index = getLowestRung(group);
    if (index === eagerRung) return getField(constructor, domains);
    const token = `${FIELD_MARK}${fieldBases.size}${FIELD_MARK}`;
    fieldBases.set(token, getFieldBase(constructor));
    addDeferred(index, { token, constructor, domains });
    return token;
  };
  const addDeferred = (index: number, deferred: DeferredField) => {
    deferredFields[index].push(deferred);
    addEffect({ kind: "field", index, deferred });
  };
  const resolveFields = (text: string) =>
    replaceTokens(text, FIELD_MARK, (token) => resolvedFields.get(token) ?? token);
  const replayFields = (index: number) => {
    for (const deferred of deferredFields[index]) {
      resolvedFields.set(
        deferred.token,
        getField(
          deferred.constructor,
          deferred.domains.map((domain) => ({ ...domain, text: resolveFields(domain.text) })),
        ),
      );
    }
  };
  const getConstructedDomain = (type: ts.Type, mask: number): (Domain | undefined)[] => {
    const symbol = getTarget(type);
    readConstructedCut(symbol);
    if (
      constructing.length >= MOST_CONSTRUCTED_DEPTH ||
      symbol === undefined ||
      expanding.some((inner) => getTarget(inner) === symbol) ||
      constructing.some((inner) => getTarget(inner) === symbol) ||
      !(symbol.declarations ?? []).some(
        (declaration) => !declaration.getSourceFile().isDeclarationFile,
      )
    ) {
      return NOT_CONSTRUCTED;
    }
    const getParts = (group: readonly Constructor[], partsMask: number) => {
      let found = RUNGS.map(() => NO_PARTS);
      for (const constructor of group) {
        const instantiation = getInstantiation(constructor, type);
        if (instantiation === undefined || !constructor.path.every((part) => isFieldName(part))) {
          continue;
        }
        const previous = new Map(
          [...instantiation.keys()].map((key) => [key, substitutions.get(key)] as const),
        );
        for (const entry of instantiation) {
          substitutions.set(entry[0], { type: entry[1], level: domainFrames.length });
        }
        const getCalled = (count: number, calledMask: number): ConstructedPart[][] => {
          const parameters = constructor.parameters.slice(0, count);
          const last = parameters.at(-1);
          const getShorter = (shorterMask: number) =>
            last?.isOptional === true
              ? getCalled(count - 1, shorterMask)
              : RUNGS.map(() => NO_PARTS);
          if (parameters.some((parameter) => parameter.type.flags & ts.TypeFlags.Never)) {
            return getShorter(calledMask);
          }
          const taken = assumed.map((notes, index) =>
            calledMask & (1 << index) ? [...notes] : NO_NOTES,
          );
          const effectStart = domainEffects.length;
          constructing.push(type);
          constructingTargetIds.push(getKeyId(getTarget(type)));
          const key = getExpansionKey(type);
          const same = enterExpansion(key, type);
          const domains = findDomains(
            parameters.map((parameter) => parameter.type),
            parameters.map((parameter) => parameter.node),
            calledMask,
          );
          leaveExpansion(key, same);
          constructing.pop();
          constructingTargetIds.pop();
          const largeMask = getRungMask(calledMask, (index) => {
            const called = domains[index];
            return (
              Array.isArray(called) &&
              called.reduce((product, domain) => product * domain.size, 1) > setBound
            );
          });
          const shorter = largeMask === 0 ? undefined : getShorter(largeMask);
          const failedMask = getRungMask(calledMask, (index) => !Array.isArray(domains[index]));
          for (let index = 0; index < RUNGS.length; index++) {
            if ((failedMask & (1 << index)) === 0) continue;
            assumed[index].clear();
            for (const entry of taken[index]) assumed[index].add(entry);
          }
          for (let index = effectStart; index < domainEffects.length; index++) {
            const effect = domainEffects[index];
            if (effect.kind === "note" && effect.group & failedMask) {
              domainEffects[index] = { ...effect, group: effect.group & ~failedMask };
            }
          }
          const shortest = failedMask === 0 ? undefined : getShorter(failedMask);
          return mapRungs(calledMask, [domains, shorter, shortest], (index) => {
            const called = domains[index];
            if (!Array.isArray(called)) return shortest?.[index] ?? NO_PARTS;
            const fewer = shorter?.[index] ?? NO_PARTS;
            return fewer.length > 0
              ? fewer
              : [{ constructor: { ...constructor, parameters }, domains: called }];
          });
        };
        const called = getCalled(constructor.parameters.length, partsMask);
        for (const entry of previous) {
          if (entry[1] === undefined) substitutions.delete(entry[0]);
          else substitutions.set(entry[0], entry[1]);
        }
        const before = found;
        found = mapRungs(partsMask, [before, called], (index) =>
          called[index].length === 0 ? before[index] : [...before[index], ...called[index]],
        );
      }
      return found;
    };
    const getGroupParts = (isRun: boolean, groupMask: number) => {
      let found = RUNGS.map(() => NO_PARTS);
      for (const isExact of [true, false]) {
        for (const group of constructorGroups) {
          const typeConstructors = group
            .get(symbol)
            ?.filter((constructor) => (constructor.runner !== undefined) === isRun);
          if (
            typeConstructors === undefined ||
            typeConstructors.some((constructor) =>
              getOwnTargets(constructor.returned).includes(symbol),
            ) !== isExact
          ) {
            continue;
          }
          const missing = getRungMask(groupMask, (index) => found[index].length === 0);
          if (missing === 0) break;
          const parts = getParts(typeConstructors, missing);
          const before = found;
          found = mapRungs(groupMask, [before, parts], (index) =>
            before[index].length > 0 ? before[index] : parts[index],
          );
        }
      }
      return found;
    };
    const isRunning = isRunAllowed;
    isRunAllowed = false;
    const direct = getGroupParts(false, mask);
    isRunAllowed = isRunning;
    const unwrappedMask = isRunning ? getRungMask(mask, (index) => direct[index].length === 0) : 0;
    const unwrapped = unwrappedMask === 0 ? undefined : getGroupParts(false, unwrappedMask);
    const runMask = getRungMask(unwrappedMask, (index) => unwrapped?.[index].length === 0);
    const run = runMask === 0 ? undefined : getGroupParts(true, runMask);
    const getLabel = (constructor: Constructor) => {
      const call = `${constructor.isNew ? "new " : ""}${constructor.module === undefined ? "" : `import(${JSON.stringify(constructor.module.specifier)}).`}${constructor.path.join(".")}(${constructor.parameters.map((parameter) => parameter.name).join(", ")})`;
      return constructor.runner === undefined ? call : `${constructor.runner.join(".")}(${call})`;
    };
    return mapRungs(mask, [direct, unwrapped, run], (index, group) => {
      const parts =
        [direct, unwrapped, run]
          .map((found) => found?.[index] ?? NO_PARTS)
          .find((found) => found.length > 0) ?? NO_PARTS;
      if (parts.length === 0) return undefined;
      addAssumed(
        group,
        `${checker.typeToString(type)} := ${parts.map((part) => getLabel(part.constructor)).join(", ")}`,
      );
      const texts = parts.map((part) => {
        const bound = part.domains.map(() => getBoundName("argument"));
        const record = `[constructed |-> [${getRungField(part.constructor, part.domains, group)} |-> <<${bound.join(", ")}>>]]`;
        return bound.length === 0
          ? `{${record}}`
          : `{${record} : ${bound.map((name, position) => `${name} \\in (${part.domains[position].text})`).join(", ")}}`;
      });
      return {
        text: texts.map((text) => `(${text})`).join(" \\cup "),
        size: parts.reduce(
          (sum, part) => sum + part.domains.reduce((product, domain) => product * domain.size, 1),
          0,
        ),
        isTagged: true,
      };
    });
  };
  const hasMethods = (type: ts.Type): boolean =>
    type.isUnion()
      ? type.types.some(hasMethods)
      : (type.flags & ts.TypeFlags.Object) !== 0 &&
        getCallback(type) === undefined &&
        type
          .getProperties()
          .some((property) => checker.getTypeOfSymbol(property).getCallSignatures().length > 0);
  const interfaces = checker.getSymbolsInScope(sourceFile, ts.SymbolFlags.Interface);
  const dateSymbol = interfaces.find((symbol) => symbol.name === "Date");
  const abortSignalSymbol = interfaces.find((symbol) => symbol.name === "AbortSignal");
  const isBuiltInType = (type: ts.Type, symbol: ts.Symbol | undefined) =>
    symbol !== undefined &&
    type.getSymbol() === symbol &&
    (symbol.declarations ?? []).every(
      (declaration) => declaration.getSourceFile().isDeclarationFile,
    );
  const getDateDomain = (type: ts.Type, mask: number): Domain => {
    const strings = {
      text: `{${DATE_VALUES.map(formatString).join(", ")}}`,
      size: DATE_VALUES.length,
    };
    const field = getField(
      {
        path: ["globalThis", "Date"],
        isNew: true,
        parameters: [
          {
            name: "value",
            type: checker.getStringType(),
            node: undefined,
            isOptional: false,
          },
        ],
        returned: type,
        typeParameters: [],
        runner: undefined,
      },
      [strings],
    );
    addAssumed(
      mask,
      `Date := ${DATE_VALUES.map((value) => `new Date(${JSON.stringify(value)})`).join(", ")}`,
    );
    const value = getBoundName("value");
    return {
      text: `{[constructed |-> [${field} |-> <<${value}>>]] : ${value} \\in ${strings.text}}`,
      size: strings.size,
      isTagged: true,
    };
  };
  const getAbortSignalDomain = (type: ts.Type, symbol: ts.Symbol, mask: number): Domain => {
    const [signals] = checker
      .getTypeOfSymbol(symbol)
      .getProperties()
      .filter((property) => property.name === "any")
      .flatMap((property) =>
        checker.getTypeOfSymbol(property).getCallSignatures()[0].getParameters(),
      );
    const getCalled = (name: string, parameter: string, parameterType: ts.Type, values: string) => {
      const field = getField(
        {
          path: ["globalThis", "AbortSignal", name],
          isNew: false,
          parameters: [
            {
              name: parameter,
              type: parameterType,
              node: undefined,
              isOptional: false,
            },
          ],
          returned: type,
          typeParameters: [],
          runner: undefined,
        },
        [{ text: values, size: 1 }],
      );
      const bound = getBoundName(parameter);
      return `({[constructed |-> [${field} |-> <<${bound}>>]] : ${bound} \\in ${values}})`;
    };
    addAssumed(mask, 'AbortSignal := AbortSignal.any([]), AbortSignal.abort("aborted")');
    return {
      text: `${getCalled("any", "signals", checker.getTypeOfSymbol(signals), "{<<>>}")} \\cup ${getCalled("abort", "reason", checker.getStringType(), '{"aborted"}')}`,
      size: 2,
      isTagged: true,
    };
  };
  const isValidRow = (row: DomainRow) => {
    for (let index = row.readsStart; index < row.readsEnd; index++) {
      if (substitutions.get(rowReadTypes[index])?.type !== rowReadSubstitutions[index]) {
        return false;
      }
    }
    for (let index = 0; index < expanding.length; index++) {
      if (
        hasId(rowIds, row.keysStart, row.targetsStart, expandingKeyIds[index]) ||
        hasId(rowIds, row.targetsStart, row.targetsEnd, expandingTargetIds[index])
      ) {
        return false;
      }
    }
    for (let index = 0; index < constructing.length; index++) {
      if (hasId(rowIds, row.targetsStart, row.targetsEnd, constructingTargetIds[index])) {
        return false;
      }
    }
    return (
      (row.mostExpanding === undefined ||
        expanding.length + row.mostExpanding < MOST_NESTED_TYPES) &&
      (row.leastExpandingCut === undefined ||
        expanding.length + row.leastExpandingCut >= MOST_NESTED_TYPES) &&
      (row.mostConstructing === undefined ||
        constructing.length + row.mostConstructing < MOST_CONSTRUCTED_DEPTH) &&
      (row.leastConstructingCut === undefined ||
        constructing.length + row.leastConstructingCut >= MOST_CONSTRUCTED_DEPTH)
    );
  };
  const addRead = (
    frame: DomainFrame,
    level: number,
    read: ts.Type,
    substitution: Substitution | undefined,
  ) => {
    if (substitution === undefined || level >= substitution.level) {
      frame.reads.set(read, substitution);
    }
  };
  const addDepths = (
    frame: DomainFrame,
    depths: StoredDepths,
    expandingDepth: number,
    constructingDepth: number,
  ) => {
    if (depths.mostExpanding !== undefined) {
      frame.mostExpanding = Math.max(frame.mostExpanding, expandingDepth + depths.mostExpanding);
    }
    if (depths.leastExpandingCut !== undefined) {
      frame.leastExpandingCut = Math.min(
        frame.leastExpandingCut,
        expandingDepth + depths.leastExpandingCut,
      );
    }
    if (depths.mostConstructing !== undefined) {
      frame.mostConstructing = Math.max(
        frame.mostConstructing,
        constructingDepth + depths.mostConstructing,
      );
    }
    if (depths.leastConstructingCut !== undefined) {
      frame.leastConstructingCut = Math.min(
        frame.leastConstructingCut,
        constructingDepth + depths.leastConstructingCut,
      );
    }
  };
  const copyDomainNames = (domain: Domain, offset: number) =>
    domain.text.includes(NAME_MARK)
      ? { ...domain, text: copyBoundNames(domain.text, offset) }
      : domain;
  const findValidRow = (rows: readonly DomainRow[], earliest: DomainRow | undefined) => {
    for (const row of rows) {
      if (earliest !== undefined && row.order > earliest.order) return earliest;
      if (isValidRow(row)) return row;
    }
    return earliest;
  };
  const findRow = (
    node: DomainRowNode,
    lastRead: number,
    earliest: DomainRow | undefined,
  ): DomainRow | undefined => {
    let found = findValidRow(node.rows, earliest);
    if (node.next === undefined) return found;
    for (const [read, substitution] of substitutions) {
      const id = getReadId(read);
      const child = id > lastRead ? node.next.get(read)?.get(substitution.type) : undefined;
      if (child !== undefined) found = findRow(child, id, found);
    }
    return found;
  };
  const replayRow = (row: DomainRow) => {
    const parent = domainFrames.at(-1);
    if (parent !== undefined) {
      for (let index = row.readsStart; index < row.readsEnd; index++) {
        const read = rowReadTypes[index];
        addRead(parent, domainFrames.length - 1, read, substitutions.get(read));
      }
      for (let index = row.keysStart; index < row.targetsStart; index++) {
        parent.keys.add(rowIds[index]);
      }
      for (let index = row.targetsStart; index < row.targetsEnd; index++) {
        parent.targets.add(rowIds[index]);
      }
      addDepths(parent, row, expanding.length, constructing.length);
    }
    const offset = boundPrefixes.length - row.firstName;
    for (let index = row.firstName; index < row.endName; index++) {
      reserveBoundName(boundPrefixes[index]);
    }
    for (const effect of row.effects) {
      if (effect.kind === "note") {
        addAssumed(effect.group, copyBoundNames(effect.note, offset));
      } else if (effect.kind === "unsure") {
        addUnsure(effect.group);
      } else {
        addDeferred(effect.index, {
          ...effect.deferred,
          domains: effect.deferred.domains.map((domain) => copyDomainNames(domain, offset)),
        });
      }
    }
    const copied = new Map<Domain | Infinite, Domain | Infinite>();
    return row.found.map((domain) => {
      const known = copied.get(domain);
      if (known !== undefined) return known;
      const copy = isUnlisted(domain) ? domain : copyDomainNames(domain, offset);
      copied.set(domain, copy);
      return copy;
    });
  };
  const findSizedDomain = (
    type: ts.Type,
    mask: number,
    search: DomainSearch = {},
  ): (Domain | Infinite)[] => {
    const isHeldOptional = search.isHeldOptional ?? false;
    const isMethod = search.isMethod ?? false;
    const getTree = () =>
      domainRows
        .get(type)
        ?.find(
          (tree) =>
            tree.mask === mask &&
            tree.node === search.node &&
            tree.isHeldOptional === isHeldOptional &&
            tree.isMethod === isMethod &&
            tree.props === search.props &&
            tree.isSampling === isSampling &&
            tree.eagerRung === eagerRung &&
            tree.numberRung === numberRung &&
            tree.isRunAllowed === isRunAllowed,
        );
    const root = getTree();
    const row = root === undefined ? undefined : findRow(root, -1, undefined);
    if (row !== undefined) return replayRow(row);
    const expandingDepth = expanding.length;
    const constructingDepth = constructing.length;
    const frame: DomainFrame = {
      expandingDepth,
      constructingDepth,
      effectStart: domainEffects.length,
      reads: new Map(),
      keys: new Set(),
      targets: new Set(),
      isOuter: false,
      mostExpanding: -Infinity,
      leastExpandingCut: Infinity,
      mostConstructing: -Infinity,
      leastConstructingCut: Infinity,
    };
    domainFrames.push(frame);
    const firstName = boundPrefixes.length;
    const found = searchSizedDomain(type, mask, search);
    domainFrames.pop();
    const parent = domainFrames.at(-1);
    if (parent !== undefined) {
      for (const read of frame.reads) addRead(parent, domainFrames.length - 1, read[0], read[1]);
      for (const key of frame.keys) parent.keys.add(key);
      for (const target of frame.targets) parent.targets.add(target);
      addDepths(parent, frame, 0, 0);
    }
    if (!frame.isOuter) {
      const effects: DomainEffect[] = [];
      let noteGroups: Map<string, number> | undefined;
      for (let index = frame.effectStart; index < domainEffects.length; index++) {
        const effect = domainEffects[index];
        if (effect.kind === "note") {
          noteGroups ??= new Map();
          const group = noteGroups.get(effect.note) ?? 0;
          if ((effect.group & ~group) === 0) continue;
          noteGroups.set(effect.note, group | effect.group);
        }
        effects.push(effect);
      }
      const readsStart = rowReadTypes.length;
      for (const read of frame.reads) {
        rowReadTypes.push(read[0]);
        rowReadSubstitutions.push(read[1]?.type);
      }
      const keysStart = rowIdsLength;
      appendIds(frame.keys);
      const targetsStart = rowIdsLength;
      appendIds(frame.targets);
      const stored: DomainRow = {
        order: domainOrder++,
        found,
        effects: effects.length === 0 ? NO_EFFECTS : effects.slice(),
        firstName,
        endName: boundPrefixes.length,
        readsStart,
        readsEnd: rowReadTypes.length,
        keysStart,
        targetsStart,
        targetsEnd: rowIdsLength,
        mostExpanding: getStoredDepth(frame.mostExpanding, expandingDepth),
        leastExpandingCut: getStoredDepth(frame.leastExpandingCut, expandingDepth),
        mostConstructing: getStoredDepth(frame.mostConstructing, constructingDepth),
        leastConstructingCut: getStoredDepth(frame.leastConstructingCut, constructingDepth),
      };
      let tree = getTree();
      if (tree === undefined) {
        tree = {
          rows: NO_ROWS,
          next: undefined,
          mask,
          node: search.node,
          isHeldOptional,
          isMethod,
          props: search.props,
          isSampling,
          eagerRung,
          numberRung,
          isRunAllowed,
        };
        const trees = domainRows.get(type);
        if (trees === undefined) domainRows.set(type, [tree]);
        else trees.push(tree);
      }
      let node: DomainRowNode = tree;
      const bound = [...frame.reads]
        .flatMap((read) => (read[1] === undefined ? [] : [[read[0], read[1].type] as const]))
        .toSorted((left, right) => getReadId(left[0]) - getReadId(right[0]));
      for (const read of bound) {
        node.next ??= new Map();
        let byType = node.next.get(read[0]);
        if (byType === undefined) {
          byType = new Map();
          node.next.set(read[0], byType);
        }
        let child: DomainRowNode | undefined = byType.get(read[1]);
        if (child === undefined) {
          child = { rows: NO_ROWS, next: undefined };
          byType.set(read[1], child);
        }
        node = child;
      }
      node.rows = node.rows.length === 0 ? [stored] : [...node.rows, stored];
    }
    if (domainFrames.length === 0) domainEffects.length = 0;
    return found;
  };
  const searchSizedDomain = (
    type: ts.Type,
    mask: number,
    search: DomainSearch,
  ): (Domain | Infinite)[] => {
    if (isBuiltInType(type, dateSymbol) && isSampling) return getUniform(getDateDomain(type, mask));
    if (abortSignalSymbol !== undefined && isBuiltInType(type, abortSignalSymbol) && isSampling) {
      return getUniform(getAbortSignalDomain(type, abortSignalSymbol, mask));
    }
    const isConstructing = hasMethods(type) && isSampling;
    const constructed = isConstructing ? getConstructedDomain(type, mask) : NOT_CONSTRUCTED;
    const listedMask = getRungMask(mask, (index) => constructed[index] === undefined);
    const expanded = listedMask === 0 ? NOT_LISTED : findListedDomain(type, listedMask, search);
    const retriedMask =
      isConstructing || !isSampling
        ? 0
        : getRungMask(listedMask, (index) => isUnlisted(expanded[index]));
    const retried = retriedMask === 0 ? NOT_CONSTRUCTED : getConstructedDomain(type, retriedMask);
    return mapRungs(
      mask,
      [constructed, expanded, retried],
      (index) => constructed[index] ?? retried[index] ?? expanded[index],
    );
  };
  const isSampled = (type: ts.Type) =>
    (type.flags &
      (ts.TypeFlags.Any |
        ts.TypeFlags.Unknown |
        ts.TypeFlags.Number |
        ts.TypeFlags.BigInt |
        ts.TypeFlags.String)) !==
      0 ||
    ((type.flags & ts.TypeFlags.TypeParameter) !== 0 && getConstraint(type) === undefined) ||
    checker.isArrayType(type) ||
    getTypeName(type) === "Iterable" ||
    (isTypeReference(type) &&
      isTupleTarget(type.target) &&
      type.target.elementFlags.some((flag) => (flag & ts.ElementFlags.Required) === 0));
  const findListedDomain = (
    type: ts.Type,
    mask: number,
    search: DomainSearch = {},
  ): (Domain | Infinite)[] => {
    const key = getExpansionKey(type);
    readListedCut(key);
    if (
      (expandingByKey.get(key) ?? NO_TYPES).some((outerType) => isSameExpansion(outerType, type))
    ) {
      return getUniform({ type, reason: "holds itself, so it has no end" });
    }
    if (expanding.length >= MOST_NESTED_TYPES) {
      return getUniform({
        type: undefined,
        reason: `its type nests more than ${MOST_NESTED_TYPES} types`,
      });
    }
    const same = enterExpansion(key, type);
    const domains = findExpandedDomain(type, mask, search);
    leaveExpansion(key, same);
    return domains;
  };
  const getRecordLength = (
    keys: readonly string[],
    fields: readonly Domain[],
    optional: readonly number[],
    suffix: number,
  ) =>
    fields.reduce(
      (sum, field, position) =>
        sum +
        (keys[position].length +
          replaceTokens(
            writeBoundNames(field.text),
            FIELD_MARK,
            (token) => `${fieldBases.get(token) ?? ""}${"_".repeat(suffix)}`,
          ).length +
          6) *
          2 ** (optional.includes(position) ? optional.length - 1 : optional.length),
      2 ** optional.length * 8,
    );
  const findExpandedDomain = (
    type: ts.Type,
    mask: number,
    search: DomainSearch,
  ): (Domain | Infinite)[] => {
    const substituted = getSubstitution(type);
    if (substituted !== undefined && substituted !== type) {
      return findSizedDomain(substituted, mask, {
        isHeldOptional: search.isHeldOptional,
        isMethod: search.isMethod,
        props: search.props,
      });
    }
    if (!isSampling && isSampled(type)) {
      return getUniform(getInfinite(type, "tla-ts can choose only some of its values"));
    }
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = getConstraint(type);
      const domains =
        constraint === undefined
          ? RUNGS.map((sampled) => ({
              text: `{${sampled.values.join(", ")}}`,
              size: sampled.values.length,
            }))
          : findSizedDomain(constraint, mask);
      return mapRungs(mask, [domains], (index, group) => {
        const domain = domains[index];
        if (!isUnlisted(domain))
          addAssumed(group, `${checker.typeToString(type)} := ${domain.text}`);
        return domain;
      });
    }
    if (type.flags & ts.TypeFlags.Unknown) {
      addAssumed(
        mask,
        `${checker.typeToString(type)} := ${UNKNOWN_VALUES.map((value) => value.label).join(", ")}`,
      );
      const index = getBoundName("index");
      return getUniform({
        text: `{[unknown |-> ${index}] : ${index} \\in 1..${UNKNOWN_VALUES.length}}`,
        size: UNKNOWN_VALUES.length,
        isTagged: true,
      });
    }
    if (type.flags & ts.TypeFlags.Boolean) return getUniform({ text: "BOOLEAN", size: 2 });
    if (type.isUnion()) {
      const members = search.isHeldOptional
        ? type.types.filter((member) => !isMissing(member))
        : type.types;
      const writtenNode = findWrittenNode(type, search.node);
      const written = writtenNode === undefined ? [] : getWrittenMembers(writtenNode);
      const places = new Map<ts.Type, WrittenPlace>();
      for (let place = 0; place < written.length; place++) {
        for (const member of written[place]) {
          if (!places.has(member.type)) places.set(member.type, { place, node: member.node });
        }
      }
      const getPlace = (member: ts.Type) => places.get(member)?.place ?? written.length;
      const literalTypes = members
        .filter((member) => getLiteral(member) !== undefined)
        .toSorted(
          (left, right) =>
            getLiteralRank(left) - getLiteralRank(right) ||
            (left.isNumberLiteral() && right.isNumberLiteral()
              ? left.value - right.value
              : getPlace(left) - getPlace(right) ||
                compareNames(getLiteral(left) ?? "", getLiteral(right) ?? "")),
        );
      const placedTypes = members
        .filter((member) => !literalTypes.includes(member))
        .map((member) => {
          const innerNode = places.get(member)?.node;
          const rank = INTRINSICS.findIndex((intrinsic) => member.flags === intrinsic.flag);
          return {
            member,
            node: innerNode,
            place: rank === -1 ? INTRINSICS.length + getPlace(member) : rank,
          };
        });
      const otherTypes = placedTypes
        .map((placed) => ({
          ...placed,
          text:
            placed.node === undefined &&
            placedTypes.some((other) => other !== placed && other.place === placed.place)
              ? printType(placed.member)
              : "",
        }))
        .toSorted((left, right) => left.place - right.place || compareNames(left.text, right.text));
      const listedOthers = findDomains(
        otherTypes.map((inner) => inner.member),
        otherTypes.map((inner) => inner.node),
        mask,
        { isMethod: search.isMethod },
      );
      return mapRungs(mask, [listedOthers], (index): Domain | Infinite => {
        const others = listedOthers[index];
        if (!Array.isArray(others)) return others;
        const getUnionShape = (taggedTypes: readonly ts.Type[]) =>
          unifyMemberShapes(type.types, (member) =>
            taggedTypes.includes(member) ? TAGGED_SHAPE : getShape(member),
          );
        const constructed = otherTypes.flatMap((inner, position) =>
          others[position].isTagged === true ? [inner.member] : [],
        );
        const isTaggable =
          getUnionShape(constructed) === undefined &&
          literalTypes.every((member) => MODEL_LITERALS.has(getLiteral(member) ?? "")) &&
          otherTypes.every(
            (inner, position) =>
              others[position].isTagged === true || TAGGED_KINDS.has(getValueKind(inner.member)),
          );
        const tagged = isTaggable
          ? others.map((other, position) => {
              const kind = getValueKind(otherTypes[position].member);
              if (other.isTagged === true || kind === "bigint") return other;
              const value = getBoundName("value");
              return {
                text: `{[${kind} |-> ${value}] : ${value} \\in (${other.text})}`,
                size: other.size,
              };
            })
          : others;
        const shape = getUnionShape(
          isTaggable ? otherTypes.map((inner) => inner.member) : constructed,
        );
        if (shape === undefined) {
          return {
            type,
            reason: "mixes values that TLC can't compare, such as a string and a number",
            isIncomparable: true,
          };
        }
        const enumerated = literalTypes.flatMap((member) => getLiteral(member) ?? []);
        return {
          text: [
            ...(enumerated.length > 0 ? [`{${enumerated.join(", ")}}`] : []),
            ...tagged.map((other) => other.text),
          ]
            .map((domain) => `(${domain})`)
            .join(" \\cup "),
          size: tagged.reduce((size, other) => size + other.size, enumerated.length),
        };
      });
    }
    const literal = getLiteral(type);
    if (literal !== undefined) return getUniform({ text: `{${literal}}`, size: 1 });
    if (type.isNumberLiteral() && Number.isInteger(type.value)) {
      return getUniform({ type, reason: "is outside the 32-bit integers that TLC lists" });
    }
    if (type.flags & ts.TypeFlags.Number) return getUniform(RUNGS[numberRung].numbers);
    if (type.flags & ts.TypeFlags.BigInt) {
      const integer = getBoundName("integer");
      return getUniform({ text: `{[bigint |-> ${integer}] : ${integer} \\in -3..3}`, size: 7 });
    }
    if (type.flags & ts.TypeFlags.String) {
      return getUniform({
        text: `{${STRING_VALUES.map(formatString).join(", ")}}`,
        size: STRING_VALUES.length,
      });
    }
    if (
      ((isSetType(type) || isMapType(type)) && getCollectionType(type) === type) ||
      checker.isTupleType(type)
    ) {
      const listedElements = findDomains(
        isTypeReference(type) ? checker.getTypeArguments(type) : [],
        getArgumentNodes(type, search.node),
        mask,
      );
      const flags =
        isTypeReference(type) && isTupleTarget(type.target) ? type.target.elementFlags : [];
      const isFixed = flags.every((flag) => (flag & ts.ElementFlags.Required) !== 0);
      const elementTypes = isTypeReference(type) ? checker.getTypeArguments(type) : [];
      const isRestShaped =
        flags.at(-1) === ts.ElementFlags.Rest &&
        flags.slice(0, -1).every((flag) => flag === ts.ElementFlags.Required) &&
        elementTypes.every((elementType) => elementType === elementTypes[0]);
      return mapRungs(
        mask,
        [listedElements, isRestShaped ? RUNGS : undefined],
        (index, group): Domain | Infinite => {
          const elements = listedElements[index];
          if (!Array.isArray(elements)) return elements;
          if (isSetType(type)) {
            return { text: `SUBSET (${elements[0].text})`, size: 2 ** elements[0].size };
          }
          if (isMapType(type)) {
            const keys = getBoundName("keys");
            return {
              text: `UNION {[${keys} -> (${elements[1].text})] : ${keys} \\in SUBSET (${elements[0].text})}`,
              size: (1 + elements[1].size) ** elements[0].size,
            };
          }
          if (isRestShaped && flags.length <= RUNGS[index].length + 1) {
            addAssumed(
              group,
              `tuples with a rest element as arrays up to length ${RUNGS[index].length}`,
            );
            return getArrayDomain(elements[0], flags.length - 1, index);
          }
          if (!isFixed) {
            return getInfinite(type, "tuples with optional or rest elements can have any length");
          }
          const size = elements.reduce((product, element) => product * element.size, 1);
          if (elements.length === 0) return { text: "{<<>>}", size };
          if (elements.length > 1) {
            return { text: elements.map((element) => `(${element.text})`).join(" \\X "), size };
          }
          const element = getBoundName("element");
          return { text: `{<<${element}>> : ${element} \\in (${elements[0].text})}`, size };
        },
      );
    }
    const isIterable = getTypeName(type) === "Iterable";
    if ((checker.isArrayType(type) || isIterable) && isTypeReference(type)) {
      const elements = findSizedDomain(checker.getTypeArguments(type)[0], mask, {
        node: getArgumentNodes(type, search.node)[0],
      });
      return mapRungs(mask, [elements, RUNGS], (index, group) => {
        const element = elements[index];
        if (isUnlisted(element)) return element;
        addAssumed(
          group,
          isIterable
            ? `iterables as arrays up to length ${RUNGS[index].length}`
            : `arrays up to length ${RUNGS[index].length}`,
        );
        return getArrayDomain(element, 0, index);
      });
    }
    const callback = getCallback(type);
    if (callback !== undefined) {
      const first = callback.getParameters().at(0);
      const declaration = first?.valueDeclaration;
      const keyType = first === undefined ? undefined : checker.getTypeOfSymbol(first);
      const listedKeys =
        declaration !== undefined && isParameter(declaration) && declaration.dotDotDotToken
          ? getUniform(
              getInfinite(
                type,
                "a callback whose first parameter is a rest parameter has no table",
              ),
            )
          : keyType === undefined
            ? getUniform({ text: "{Undefined}", size: 1 })
            : findSizedDomain(keyType, mask);
      const keys = mapRungs(mask, [listedKeys], (index) => {
        const keyDomain = listedKeys[index];
        if (isUnlisted(keyDomain)) return keyDomain;
        const keyKind = keyType === undefined ? "model" : getShape(keyType)?.kind;
        return ["model", "boolean", "number", "string"].includes(keyKind ?? "")
          ? keyDomain
          : getInfinite(type, "a callback's table takes only primitives as its first argument");
      });
      const predicate = checker.getTypePredicateOfSignature(callback);
      if (predicate?.kind === ts.TypePredicateKind.Identifier && predicate.parameterIndex === 0) {
        const guard = getTypeTerm(getListed(predicate.type), []);
        return mapRungs(mask, [keys], (index, group): Domain | Infinite => {
          const keyDomain = keys[index];
          if (isUnlisted(keyDomain)) return keyDomain;
          addAssumed(group, "type predicates as the type tests they declare");
          const table = getBoundName("table");
          return {
            text: `{[guard |-> ${table}] : ${table} \\in [(${keyDomain.text}) -> {${guard}}]}`,
            size: 1,
          };
        });
      }
      const isPredicate = predicate !== undefined;
      const valuesMask = getRungMask(mask, (index) => !isUnlisted(keys[index]) || !isPredicate);
      const returned = callback.getReturnType();
      const isPromised =
        !search.isMethod && getTypeName(returned) === "Promise" && isTypeReference(returned);
      const listedValues =
        valuesMask === 0
          ? NOT_LISTED
          : findSizedDomain(
              isPromised ? checker.getTypeArguments(returned)[0] : returned,
              valuesMask,
            );
      return mapRungs(mask, [keys, listedValues], (index, group): Domain | Infinite => {
        const keyDomain = keys[index];
        if ((valuesMask & (1 << index)) === 0) return keyDomain;
        const values = listedValues[index];
        if (isUnlisted(values)) return values;
        const getPromised = (domain: Domain): Domain => {
          if (!isPromised) return domain;
          addAssumed(group, "promises that callbacks return as fulfilled at once");
          const inner = getBoundName("inner");
          return {
            text: `{[promised |-> ${inner}] : ${inner} \\in ${domain.text}}`,
            size: domain.size,
          };
        };
        if (isUnlisted(keyDomain)) {
          addAssumed(
            group,
            `${search.isMethod ? "methods" : "callbacks"} whose first argument no table keys as constants`,
          );
          const value = getBoundName("value");
          return getPromised({
            text: `{[constant |-> ${value}] : ${value} \\in (${values.text})}`,
            size: values.size,
          });
        }
        addAssumed(
          group,
          `${search.isMethod ? "methods" : "callbacks"} as tables of ${first === undefined ? "no argument" : "their first argument"}`,
        );
        const table = getBoundName("table");
        return getPromised({
          text: `{[callback |-> ${table}] : ${table} \\in [(${keyDomain.text}) -> (${values.text})]}`,
          size: values.size ** keyDomain.size,
        });
      });
    }
    const declared = type
      .getProperties()
      .filter((property) => search.props?.has(property.name) ?? true);
    const writtenKeys = declared.some((property) => property.declarations === undefined)
      ? (findWrittenKeys(type, search.node) ?? [])
      : undefined;
    const getKeyPlace = (name: string) => {
      const place = writtenKeys?.findIndex((members) => members.includes(name)) ?? -1;
      return place === -1 ? (writtenKeys?.length ?? 0) : place;
    };
    const properties =
      writtenKeys === undefined
        ? declared
        : declared.toSorted(
            (left, right) =>
              getKeyPlace(left.name) - getKeyPlace(right.name) ||
              compareNames(left.name, right.name),
          );
    if (search.props !== undefined && properties.length === 0) {
      return getUniform({ text: `{[${getBoundName("field")} \\in {} |-> TRUE]}`, size: 1 });
    }
    const objectTypes = type.isIntersection() ? type.types : [type];
    const isRecord =
      objectTypes.every((member) => (member.flags & ts.TypeFlags.Object) !== 0) &&
      type.getCallSignatures().length === 0 &&
      checker.getIndexInfosOfType(type).length === 0 &&
      properties.length > 0;
    if (!isRecord) {
      return getUniform(
        getInfinite(type, "use a union of literals, or records, tuples, and sets of them"),
      );
    }
    if (
      objectTypes.some((member) => {
        const declaration = member.getSymbol()?.valueDeclaration;
        return declaration !== undefined && isClassLike(declaration);
      })
    ) {
      return getUniform(getInfinite(type, "tla-ts can't list the instances of a class"));
    }
    const fieldTypes = properties.map((property) => checker.getTypeOfSymbol(property));
    const fieldNodes = properties.map((property) => {
      const innerDeclaration = property.valueDeclaration;
      return innerDeclaration !== undefined &&
        (isPropertySignature(innerDeclaration) || isPropertyDeclaration(innerDeclaration))
        ? innerDeclaration.type
        : undefined;
    });
    const isOptionalField = (position: number) =>
      (properties[position].flags & ts.SymbolFlags.Optional) !== 0;
    const getRecordCount = (fields: readonly Domain[]) =>
      fields.reduce(
        (product, field, position) =>
          product * (isOptionalField(position) ? field.size + 1 : field.size),
        1,
      );
    const listedFields = findDomains(fieldTypes, fieldNodes, mask, {
      isHeldOptional: isOptionalField,
      isMethod: true,
    });
    const outerNumbers = numberRung;
    const narrowedNumbers = RUNGS.map(() => outerNumbers);
    for (let narrower = outerNumbers + 1; narrower < RUNGS.length; narrower++) {
      const largeMask = getRungMask(mask, (index) => {
        const fields = listedFields[index];
        return Array.isArray(fields) && getRecordCount(fields) > setBound;
      });
      if (largeMask === 0) break;
      numberRung = narrower;
      const narrowed = findDomains(fieldTypes, fieldNodes, largeMask, {
        isHeldOptional: isOptionalField,
        isMethod: true,
      });
      numberRung = outerNumbers;
      let isNarrowed = false;
      for (let index = 0; index < RUNGS.length; index++) {
        const fields = narrowed[index];
        const before = listedFields[index];
        if (
          (largeMask & (1 << index)) === 0 ||
          !Array.isArray(fields) ||
          !Array.isArray(before) ||
          getRecordCount(fields) === getRecordCount(before)
        )
          continue;
        listedFields[index] = fields;
        narrowedNumbers[index] = narrower;
        isNarrowed = true;
      }
      if (!isNarrowed) break;
    }
    return mapRungs(mask, [listedFields, narrowedNumbers], (index, group): Domain | Infinite => {
      const fields = listedFields[index];
      if (!Array.isArray(fields)) return fields;
      if (narrowedNumbers[index] !== outerNumbers) {
        const numbers = RUNGS[narrowedNumbers[index]].numbers.text;
        const count = getRecordCount(fields);
        if (count > setBound) {
          return getInfinite(
            type,
            `it has ${count.toLocaleString("en-US")} values with numbers as ${numbers}, more than the ${setBound.toLocaleString("en-US")} TLC lists`,
          );
        }
        addAssumed(group, `numbers in ${printType(type)} as ${numbers}`);
      }
      const keys = properties.map((property) => property.name);
      const unnamed = keys.find((key) => !isNumericKey(key) && !isFieldName(key));
      if (unnamed !== undefined) return getInfinite(type, `TLA+ can't name the field ${unnamed}`);
      const optional = properties.flatMap((property, position) =>
        property.flags & ts.SymbolFlags.Optional ? [position] : [],
      );
      if (optional.length > 0 && keys.some(isNumericKey)) {
        return getInfinite(
          type,
          `the optional field ${properties[optional[0]].name} may be missing`,
        );
      }
      if (optional.length > 0) {
        if (getRecordCount(fields) > setBound) {
          return getInfinite(type, `it has more than ${setBound} values, which TLC lists at most`);
        }
        if (getRecordLength(keys, fields, optional, 0) > MOST_DOMAIN_CHARACTERS) {
          return getInfinite(
            type,
            `its ${2 ** optional.length} records' TLA+ would run past ${MOST_DOMAIN_CHARACTERS.toLocaleString("en-US")} characters`,
          );
        }
        if (getRecordLength(keys, fields, optional, MOST_FIELD_SUFFIX) > MOST_DOMAIN_CHARACTERS) {
          addUnsure(group);
        }
        const parts = Array.from({ length: 2 ** optional.length }, (_value, held) => {
          const shown = keys.flatMap((_innerValue, position) => {
            const bit = optional.indexOf(position);
            return bit === -1 || held & (1 << bit) ? [position] : [];
          });
          return shown.length === 0
            ? { text: `{[${getBoundName("field")} \\in {} |-> TRUE]}`, size: 1 }
            : {
                text: `[${shown.map((position) => `${keys[position]} : (${fields[position].text})`).join(", ")}]`,
                size: shown.reduce((product, position) => product * fields[position].size, 1),
              };
        });
        return {
          text: parts.map((part) => `(${part.text})`).join(" \\cup "),
          size: parts.reduce((sum, part) => sum + part.size, 0),
        };
      }
      const size = fields.reduce((product, field) => product * field.size, 1);
      if (!keys.some(isNumericKey)) {
        return {
          text: `[${keys.map((key, position) => `${key} : (${fields[position].text})`).join(", ")}]`,
          size,
        };
      }
      if (
        !keys.every(isNumericKey) ||
        fieldTypes.some((fieldType) => fieldType !== fieldTypes[0])
      ) {
        return {
          type,
          reason: "has numeric keys, so every key must be a number with the same value type",
        };
      }
      return {
        text: `[{${keys
          .map(Number)
          .sort((left, right) => left - right)
          .join(", ")}} -> (${fields[0].text})]`,
        size,
      };
    });
  };
  const getListedText = (type: ts.Type, domain: Domain | Infinite): string | Infinite => {
    if (isUnlisted(domain)) return domain;
    return domain.size > setBound
      ? getInfinite(type, `it has more than ${setBound} values, which TLC lists at most`)
      : domain.text;
  };
  const findRungDomain = (type: ts.Type, search: DomainSearch = {}) => {
    eagerRung = RUNGS.indexOf(rung);
    return findSizedDomain(type, 1 << eagerRung, search)[eagerRung];
  };
  const findDomain = (type: ts.Type, search: DomainSearch) =>
    getListedText(type, findRungDomain(type, search));
  const getType = (node: ts.ParameterDeclaration | ts.VariableDeclaration) =>
    checker.getTypeAtLocation(node.name);
  // The values that a parameter of an exported function ranges over, which TLC lists.
  const getDomain = (parameter: Parameter) => {
    const node = parameter.node;
    const domain = findDomain(parameter.type, { node: node.type, props: parameter.props });
    if (!isInfinite(domain)) return writeBoundNames(domain);
    const name = isIdentifier(node.name) ? node.name.text : undefined;
    if (name === undefined) throw new TlaTypeScriptError(getMessage(domain), node);
    throw new TlaTypeScriptError(
      `tla-ts can't choose every value of the parameter ${name}: ${getMessage(domain)}. Give ${name} a finite type, such as a union of literals, or records and tuples of them, or call the function from a script instead`,
      node,
    );
  };
  const keptCounts = new Map<Exported, number>();
  const keptProps = new Map<Exported, ReadonlySet<string>>();
  const getParameters = (definition: Exported): Parameter[] =>
    definition.node.parameters.slice(0, keptCounts.get(definition)).map((node, index) => {
      const symbol = definition.signature?.value.getParameters()[index];
      return {
        node,
        name: node.name.getText(),
        symbol: isIdentifier(node.name) ? getSymbol(node.name) : undefined,
        type:
          symbol === undefined
            ? getType(node)
            : checker.getTypeOfSymbolAtLocation(symbol, definition.declaration),
        props: index === 0 ? keptProps.get(definition) : undefined,
      };
    });
  const getReturnType = (definition: Exported) =>
    definition.signature?.value.getReturnType() ??
    checker.getSignatureFromDeclaration(definition.node)?.getReturnType();
  const primitiveTypes = [
    { kind: "boolean", type: checker.getBooleanType() },
    { kind: "number", type: checker.getNumberType() },
    { kind: "string", type: checker.getStringType() },
    { kind: "bigint", type: checker.getBigIntType() },
    { kind: "symbol", type: checker.getESSymbolType() },
  ];
  const getPrimitiveKinds = (type: ts.Type) =>
    primitiveTypes.flatMap((primitive) =>
      checker.isTypeAssignableTo(primitive.type, type) ? [primitive.kind] : [],
    );
  const getTypeTerm = (type: ts.Type, outer: readonly ts.Type[]): string => {
    const getInner = (inner: ts.Type) => getTypeTerm(inner, [...outer, type]);
    const getTerms = (kind: string, types: readonly ts.Type[]) => {
      const terms = types.map(getInner);
      return kind === "union" && terms.includes(ANY_TERM)
        ? ANY_TERM
        : `[kind |-> "${kind}", types |-> <<${terms.join(", ")}>>]`;
    };
    if (
      outer.includes(type) ||
      type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeVariable)
    ) {
      return ANY_TERM;
    }
    if (type.flags & ts.TypeFlags.Never) return getTerms("union", []);
    if (type.isUnion()) return getTerms("union", type.types);
    if (type.isIntersection()) return getTerms("all", type.types);
    if (type.isStringLiteral()) {
      return `[kind |-> "literal", value |-> Str(${getUnitsOf(type.value)})]`;
    }
    if (type.isNumberLiteral() && isTlcInteger(type.value)) {
      return `[kind |-> "literal", value |-> IntV(${type.value})]`;
    }
    if (type.flags & ts.TypeFlags.BooleanLiteral) {
      return `[kind |-> "literal", value |-> Bool(${checker.typeToString(type) === "true" ? "TRUE" : "FALSE"})]`;
    }
    const kind = TYPE_KINDS.find((entry) => type.flags & entry.flag);
    if (kind !== undefined) return getKindTerm(kind.kinds);
    if (!isObjectType(type)) return ANY_TERM;
    if (type.getCallSignatures().length > 0) return getKindTerm(["function"]);
    const elements = isTypeReference(type) ? checker.getTypeArguments(type) : [];
    if (checker.isArrayType(type))
      return `[kind |-> "array", element |-> ${getInner(elements[0])}]`;
    if (isTypeReference(type) && isTupleTarget(type.target)) {
      return type.target.elementFlags.every((flag) => flag === ts.ElementFlags.Required)
        ? `[kind |-> "tuple", types |-> <<${elements.map(getInner).join(", ")}>>]`
        : `[kind |-> "array", element |-> ${getTerms("union", elements)}]`;
    }
    const symbol = type.getSymbol();
    if (
      (symbol?.declarations ?? []).every(
        (declaration) => declaration.getSourceFile().isDeclarationFile,
      )
    ) {
      return getKindTerm(["object", "function", ...getPrimitiveKinds(type)]);
    }
    if (outer.some((innerType) => innerType.getSymbol() === symbol)) return ANY_TERM;
    const properties = type
      .getProperties()
      .filter((property) => !property.name.startsWith("__@") && !property.name.startsWith("#"));
    return `[kind |-> "object", keys |-> <<${properties.map((property) => `Str(${getUnitsOf(property.name)})`).join(", ")}>>, types |-> <<${properties.map((property) => getInner(checker.getTypeOfSymbol(property))).join(", ")}>>, primitives |-> ${getKindSet(getPrimitiveKinds(type))}]`;
  };
  const getReturnTerm = (definition: Exported) => {
    const returned = getReturnType(definition);
    const written = definition.node.type ?? ts.getJSDocReturnType(definition.node);
    if (
      written === undefined ||
      returned === undefined ||
      (program.options.strictNullChecks ?? program.options.strict) !== true
    ) {
      return [];
    }
    const inner = getTypeTerm(
      isAwaited(definition.node) ? (checker.getAwaitedType(returned) ?? returned) : returned,
      [],
    );
    const term =
      inner === ANY_TERM || !isAwaited(definition.node)
        ? inner
        : `[kind |-> "awaited", type |-> ${inner}]`;
    return term === ANY_TERM
      ? []
      : [[definition.name, { term, written: written.getText().replace(/\s+/g, " ") }] as const];
  };
  const getBases = (type: ts.Type): ts.Type[] => {
    const target = isTypeReference(type) ? type.target : type;
    return isInterfaceType(target)
      ? checker.getBaseTypes(target).flatMap((base) => [base, ...getBases(base)])
      : [];
  };
  const constructorGroups = getConstructorGroups().map((group) => {
    const made = new Map<ts.Symbol | undefined, Constructor[]>();
    for (const constructor of group) {
      for (const target of new Set([
        ...getOwnTargets(constructor.returned),
        ...getBases(constructor.returned).map(getTarget),
      ])) {
        const known = made.get(target);
        if (known === undefined) made.set(target, [constructor]);
        else known.push(constructor);
      }
    }
    return made;
  });
  const getGuard = (
    statement: ts.Statement,
    parameters: Parameter[],
    chosen: ReadonlySet<Parameter>,
  ) => {
    if (
      !isIfStatement(statement) ||
      statement.elseStatement !== undefined ||
      !isBareReturn(statement.thenStatement) ||
      !isPrefixUnaryExpression(statement.expression) ||
      statement.expression.operator !== ts.SyntaxKind.ExclamationToken
    ) {
      return undefined;
    }
    const operand = statement.expression.operand;
    const call = isParenthesizedExpression(operand) ? operand.expression : operand;
    if (
      !isCallExpression(call) ||
      !isPropertyAccessExpression(call.expression) ||
      call.expression.name.text !== "has" ||
      call.arguments.length !== 1
    ) {
      return undefined;
    }
    const findUsed = (node: ts.Node): Parameter[] => [
      ...parameters.filter(
        (parameter) => isIdentifier(node) && parameter.symbol === getSymbol(node),
      ),
      ...node.getChildren().flatMap(findUsed),
    ];
    const argument = call.arguments[0];
    const parameter = parameters.find(
      (candidate) => candidate.symbol !== undefined && candidate.symbol === getSymbol(argument),
    );
    const set = call.expression.expression;
    const used = findUsed(set);
    return parameter === undefined ||
      chosen.has(parameter) ||
      !used.every((candidate) => chosen.has(candidate)) ||
      !isSetType(checker.getTypeAtLocation(set))
      ? undefined
      : { parameter, isDependent: used.length > 0 };
  };
  const readGuards = (definition: Exported, parameters: Parameter[]) => {
    const statements = isBlock(definition.body) ? definition.body.statements : [];
    const chosen = new Map<Parameter, boolean>();
    for (const statement of statements) {
      const guard = getGuard(statement, parameters, new Set(chosen.keys()));
      if (guard === undefined) break;
      chosen.set(guard.parameter, guard.isDependent);
    }
    return chosen;
  };
  const isExact = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.every(isExact);
    if (getLiteral(type) !== undefined || type.flags & ts.TypeFlags.Boolean) return true;
    if (
      type.flags &
        (ts.TypeFlags.Number |
          ts.TypeFlags.BigInt |
          ts.TypeFlags.String |
          ts.TypeFlags.TypeParameter) ||
      checker.isArrayType(type) ||
      getTypeName(type) === "Iterable" ||
      type.getCallSignatures().length > 0 ||
      (checker.isTupleType(type) &&
        isTypeReference(type) &&
        isTupleTarget(type.target) &&
        type.target.elementFlags.includes(ts.ElementFlags.Rest))
    ) {
      return false;
    }
    const typeArguments = isTypeReference(type) ? checker.getTypeArguments(type) : [];
    if (isSetType(type) || isMapType(type) || checker.isTupleType(type)) {
      return typeArguments.every(isExact);
    }
    return type.getProperties().every((property) => isExact(checker.getTypeOfSymbol(property)));
  };
  const readStateGuards = (definition: Exported, parameters: Parameter[]) =>
    new Map(
      [...readGuards(definition, parameters)].filter((entry) => {
        const type = entry[0].type;
        return isInfinite(findDomain(type, { node: entry[0].node.type })) || !isExact(type);
      }),
    );
  const isStepExport = (definition: Exported) => {
    if (isStarted(definition.node)) return true;
    if (variables.length === 0 || components.has(definition) || hooks.has(definition)) return false;
    const returnType = getReturnType(definition);
    const written = findWrittenState(definition.body, new Set());
    if (
      written !== undefined &&
      definition.node.parameters.length === 0 &&
      returnType !== undefined &&
      (returnType.flags & ts.TypeFlags.BooleanLike) !== 0 &&
      getTag(definition) === undefined
    ) {
      throw new TlaTypeScriptError(
        `tla-ts can't tell whether ${getShownName(definition)} is an action or an invariant: it returns a boolean, as an invariant does, and writes ${written.text}, as an action does. Return nothing from an action, and write no state in an invariant`,
        written,
      );
    }
    if (written !== undefined) return true;
    return (
      returnType === undefined ||
      (returnType.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) !== 0
    );
  };
  const getUnlistedKind = (type: ts.Type, node?: ts.TypeNode): string | undefined => {
    if (type.flags & ts.TypeFlags.Any) return node === undefined ? UNTYPED_KIND : ANY_KIND;
    if (type.flags & ts.TypeFlags.Unknown) return "unknown";
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      return getTypeArguments(type).some((element) => element.flags & ts.TypeFlags.Any)
        ? `an array of ${ANY_KIND}`
        : undefined;
    }
    if (type.isUnion()) {
      const kinds = type.types.map((member) => getUnlistedKind(member));
      const kind = UNLISTED_KINDS.find((candidate) => kinds.includes(candidate));
      return kind === undefined ? undefined : `a union with ${kind}`;
    }
    if (getCallback(type) !== undefined || getTypeName(type) === "Iterable") return undefined;
    if (type.getCallSignatures().length > 0) return "a function";
    const declaration = type.getSymbol()?.valueDeclaration;
    if (declaration !== undefined && isClassLike(declaration)) return "an instance of a class";
    return hasMethods(type) ? "an object with methods" : undefined;
  };
  // The kind of a union's value that TLC compares only with values of its kind.
  const getValueKind = (type: ts.Type) =>
    type.flags & ts.TypeFlags.NumberLike
      ? "number"
      : type.flags & ts.TypeFlags.BigIntLike
        ? "bigint"
        : type.flags & ts.TypeFlags.StringLike
          ? "string"
          : type.flags & ts.TypeFlags.BooleanLike
            ? "boolean"
            : checker.isArrayType(type) || checker.isTupleType(type)
              ? "array"
              : isSetType(type)
                ? "Set"
                : isMapType(type)
                  ? "Map"
                  : "object";
  const getMixedKinds = (type: ts.Type) => {
    const kinds = new Set<string>(
      (type.isUnion() ? type.types : [type])
        .filter((member) => getLiteral(member) !== "Null" && getLiteral(member) !== "Undefined")
        .map(getValueKind),
    );
    return VALUE_KINDS.filter((kind) => kinds.has(kind));
  };
  const getListCount = (facts: ExportFacts) =>
    facts.parameters.reduce((product, parameter, index) => {
      const domain = facts.domains[index];
      return facts.guarded.has(parameter) || isUnlisted(domain) ? product : product * domain.size;
    }, 1);
  const findUnlisted = (facts: ExportFacts) => {
    const index = facts.parameters.findIndex(
      (parameter, position) =>
        !facts.guarded.has(parameter) &&
        isInfinite(getListedText(parameter.type, facts.domains[position])),
    );
    return index === -1 ? undefined : { parameter: facts.parameters[index], index };
  };
  const getUnlistedReason = (unlisted: Parameter, domain: Domain | Infinite) => {
    const type = unlisted.type;
    const kind = getUnlistedKind(type, unlisted.node.type);
    const listedText = getListedText(type, domain);
    const kinds = getMixedKinds(type);
    if (kind !== undefined) {
      return `its parameter ${unlisted.name} is ${kind}, whose values tla-ts can't list`;
    }
    return isInfinite(listedText) && listedText.isIncomparable === true && kinds.length > 1
      ? `its parameter ${unlisted.name} is a union of ${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}, whose values TLC can't compare`
      : `its parameter ${unlisted.name} takes values it can't list: ${isInfinite(listedText) ? getMessage(listedText) : ""}`;
  };
  const isLeftOut = (facts: ExportFacts, index: number) => {
    const parameter = facts.parameters[index];
    const kind = getUnlistedKind(parameter.type, parameter.node.type);
    return (
      parameter.node.dotDotDotToken === undefined &&
      checker.isOptionalParameter(parameter.node) &&
      !facts.guarded.has(parameter) &&
      kind !== UNTYPED_KIND &&
      kind !== ANY_KIND &&
      isInfinite(getListedText(parameter.type, facts.domains[index]))
    );
  };
  const getUncalledReason = (definition: Exported, facts: ExportFacts) => {
    if (getTag(definition) !== undefined) return undefined;
    const found = findUnlisted(facts);
    const count = getListCount(facts);
    if (found === undefined && count > setBound) {
      return `its parameters make ${count.toLocaleString("en-US")} argument lists, more than the ${setBound.toLocaleString("en-US")} it lists`;
    }
    if (found !== undefined) return getUnlistedReason(found.parameter, facts.domains[found.index]);
    return definition.node.parameters.length === 0 &&
      (isFunctionDeclaration(definition.node) ||
        isArrowFunction(definition.node) ||
        isFunctionExpression(definition.node)) &&
      isAlwaysThrowing(definition.node)
      ? "every call of it throws"
      : undefined;
  };
  const getReadProps = (definition: Exported, parameter: ts.ParameterDeclaration) => {
    const read = new Set<string>();
    const addPattern = (pattern: ts.ObjectBindingPattern) =>
      pattern.elements.every((element) => {
        const key = element.propertyName ?? element.name;
        if (element.dotDotDotToken !== undefined) return true;
        if (!isIdentifier(key) && !isStringLiteral(key) && !isNumericLiteral(key)) {
          return false;
        }
        read.add(key.text);
        return true;
      });
    if (isObjectBindingPattern(parameter.name)) {
      return addPattern(parameter.name) ? read : undefined;
    }
    if (!isIdentifier(parameter.name)) return undefined;
    const symbol = getSymbol(parameter.name);
    let isNamed = true;
    const visit = (node: ts.Node) => {
      if (isIdentifier(node) && getSymbol(node) === symbol) {
        const parent = node.parent;
        if (isPropertyAccessExpression(parent) && parent.expression === node) {
          read.add(parent.name.text);
        } else if (isElementAccessExpression(parent) && parent.expression === node) {
          if (isStringLiteralLike(parent.argumentExpression)) {
            read.add(parent.argumentExpression.text);
          } else isNamed = false;
        } else if (
          isVariableDeclaration(parent) &&
          parent.initializer === node &&
          isObjectBindingPattern(parent.name)
        ) {
          isNamed &&= addPattern(parent.name);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(definition.body);
    return isNamed ? read : undefined;
  };
  const isOptionalProp = (property: ts.Symbol) => (property.flags & ts.SymbolFlags.Optional) !== 0;
  const isUnlistedProp = (property: ts.Symbol) =>
    isUnlisted(findRungDomain(checker.getTypeOfSymbol(property)));
  const getUnlistedPropReason = (property: ts.Symbol) =>
    `its prop ${property.name} is ${printType(checker.getTypeOfSymbol(property))}, whose values tla-ts can't list`;
  const planProps = (definition: Exported): PropsPlan => {
    const props = getParameters(definition).at(0);
    if (props === undefined) return LISTED_PROPS;
    const properties = props.type.getProperties();
    isSampling = false;
    const unlisted = properties.filter(isUnlistedProp);
    isSampling = true;
    if (unlisted.length === 0) return LISTED_PROPS;
    const read = getReadProps(definition, props.node);
    const named = properties.filter(
      (property) => !isOptionalProp(property) || (read?.has(property.name) ?? true),
    );
    const stopped = named.find((property) => !isOptionalProp(property) && isUnlistedProp(property));
    if (stopped !== undefined) return { kind: "stopped", reason: getUnlistedPropReason(stopped) };
    const leftOut = named.filter(isUnlistedProp);
    const kept = named.filter((property) => !leftOut.includes(property));
    keptProps.set(definition, new Set(kept.map((property) => property.name)));
    return {
      kind: "narrowed",
      sampled: kept.filter((property) => unlisted.includes(property)),
      leftOut,
      unread: properties.length - named.length,
    };
  };
  const getPropsNotes = (shownName: string, plan: NarrowedProps) => [
    ...plan.sampled.map((property) => {
      const type = checker.getTypeOfSymbol(property);
      const domain = findRungDomain(type, {
        isHeldOptional: isOptionalProp(property),
        isMethod: true,
      });
      return `tla-ts renders ${shownName} with its prop ${property.name} only from ${isUnlisted(domain) ? "" : writeBoundNames(domain.text)}, a sample of the values of ${printType(type)}`;
    }),
    ...plan.leftOut.map(
      (property) =>
        `tla-ts renders ${shownName} without its prop ${property.name}: ${getUnlistedPropReason(property)}`,
    ),
    ...(plan.unread === 0
      ? []
      : [
          `tla-ts renders ${shownName} without the ${plan.unread} optional props it doesn't read by name`,
        ]),
  ];
  const notes: string[] = [];
  const getFacts = (definition: Exported, isStep: boolean, mask: number) => {
    const parameters = getParameters(definition);
    eagerRung = getLowestRung(mask);
    unsureRungs = 0;
    for (let index = 0; index < RUNGS.length; index++) {
      if ((mask & (1 << index)) === 0) continue;
      assumed[index].clear();
      deferredFields[index] = [];
    }
    const domains = parameters.map((parameter) =>
      parameter.node.dotDotDotToken === undefined
        ? findSizedDomain(parameter.type, mask, {
            node: parameter.node.type,
            props: parameter.props,
          })
        : findListedDomain(parameter.type, mask, { node: parameter.node.type }),
    );
    const guarded: ReadonlyMap<Parameter, boolean> = isStep
      ? readGuards(definition, parameters)
      : new Map();
    return (index: number): ExportFacts => ({
      parameters,
      domains: domains.map((domain) => domain[index]),
      assumed: [
        ...new Set([...assumed[index]].map((note) => writeBoundNames(resolveFields(note)))),
      ].toSorted((left, right) => Number(right.includes(" := ")) - Number(left.includes(" := "))),
      guarded,
    });
  };
  const hasSampleNote = (taken: readonly string[]) =>
    taken.some((entry) => !entry.startsWith("arrays up to length"));
  const isInstantiated = (taken: readonly string[]) =>
    taken.some(
      (entry) => !entry.startsWith("arrays up to length") && !entry.startsWith("numbers in "),
    );
  const rungs = new Map<Exported, Rung>();
  const steps: Exported[] = [];
  const callSites = new Map<string, CallSite[]>();
  const isExiting = !isProcessDeclared(sourceFile);
  const exits = exported.filter((definition) => {
    const body = definition.body;
    return (
      isExiting &&
      definition.node.parameters.length === 0 &&
      (isBlock(body)
        ? body.statements.length === 1 && isProcessExit(body.statements[0])
        : isProcessExit(body))
    );
  });
  const readComponent =
    react?.isReactJsx === true ? createComponentReader(checker, sourceFile) : undefined;
  const components = new Set(
    exported.filter((definition) => {
      const returned = getReturnType(definition);
      return (
        readComponent !== undefined &&
        returned !== undefined &&
        definition.node.parameters.every((parameter) => parameter.dotDotDotToken === undefined) &&
        readComponent(
          getParameters(definition).map((parameter) => parameter.type),
          returned,
          definition.body,
        )
      );
    }),
  );
  const importsReact = (file: ts.SourceFile) =>
    file.statements.some(
      (statement) =>
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === "react",
    );
  const getShownName = (definition: Exported) =>
    definition.imported?.path ?? bindings.get(definition.name) ?? definition.name;
  const hooks = new Set(
    exported.filter(
      (definition) =>
        importsReact(definition.declaration.getSourceFile()) &&
        !components.has(definition) &&
        /^use[A-Z0-9]/.test(definition.imported?.name ?? getShownName(definition)),
    ),
  );
  const called = exported.filter((definition, exportIndex) => {
    boundIndexes.length = 0;
    if (exits.includes(definition)) return false;
    const isStep = isStepExport(definition);
    const isComponent = components.has(definition);
    const isHook = hooks.has(definition);
    rung = RUNGS[0];
    const propsPlan = isComponent ? planProps(definition) : LISTED_PROPS;
    const getRungFacts = getFacts(definition, isStep, ALL_RUNGS);
    const unsure = unsureRungs;
    let facts = getRungFacts(0);
    let isRewalked = false;
    const fitting = RUNGS.find((candidate, index) => {
      if (index > 0) {
        rung = candidate;
        isRewalked ||= (unsure & (1 << index)) !== 0;
        if (isRewalked) {
          facts = getFacts(definition, isStep, 1 << index)(index);
        } else {
          replayFields(index);
          facts = getRungFacts(index);
        }
      }
      return !isInstantiated(facts.assumed) || getListCount(facts) <= INSTANTIATED_LISTS;
    });
    rung = fitting ?? RUNGS[RUNGS.length - 1];
    rungs.set(definition, rung);
    const isShortenable =
      !isComponent &&
      !isHook &&
      getTag(definition) === undefined &&
      definition.signature?.isArityDispatched !== true;
    let kept = facts.parameters.length;
    while (isShortenable && kept > 0 && isLeftOut(facts, kept - 1)) kept--;
    const shownName = getShownName(definition);
    const leftOut = facts.parameters
      .slice(kept)
      .map(
        (parameter, index) =>
          `tla-ts calls ${shownName} without ${parameter.name}: ${getUnlistedReason(parameter, facts.domains[kept + index])}`,
      );
    if (kept < facts.parameters.length) {
      facts = {
        parameters: facts.parameters.slice(0, kept),
        domains: facts.domains.slice(0, kept),
        assumed: facts.assumed,
        guarded: facts.guarded,
      };
    }
    const taken = facts.assumed;
    const count = getListCount(facts);
    const reason =
      heldExports.get(exportIndex) ??
      (propsPlan.kind === "stopped" ? propsPlan.reason : undefined) ??
      getUncalledReason(definition, facts) ??
      (fitting === undefined
        ? `its parameters make ${count.toLocaleString("en-US")} argument lists with ${taken.join("; ")}, more than the ${INSTANTIATED_LISTS.toLocaleString("en-US")} it calls with values in place of a type`
        : undefined) ??
      ((isComponent || isHook) && react?.isMountable !== true
        ? `it's a React ${isComponent ? "component" : "hook, which only a component's render calls"}, and tla-ts renders one only in an ES module that resolves react, react-dom, react-dom/client and react-dom/server`
        : undefined);
    const signatureText =
      definition.signature === undefined ? "" : ` by ${definition.signature.note}`;
    const taking = hasSampleNote(taken)
      ? `${signatureText === "" ? "" : ","} with ${taken.join("; ")}`
      : "";
    const props = getParameters(definition).at(0);
    const untyped =
      reason === undefined || isStep || getTag(definition) !== undefined
        ? undefined
        : findUnlisted(facts)?.parameter;
    const untypedKind =
      untyped === undefined ? undefined : getUnlistedKind(untyped.type, untyped.node.type);
    const sites =
      untypedKind !== UNTYPED_KIND && untypedKind !== ANY_KIND
        ? []
        : findCallSites(definition.node, calleeNames.get(definition) ?? new Set());
    if (untyped !== undefined && sites.length > 0) {
      callSites.set(definition.name, sites);
      notes.push(
        `tla-ts calls ${shownName}${signatureText} only on the program's own literal calls, as its parameter ${untyped.name} is ${untypedKind}: ${sites.map((site) => site.origin).join(", ")}`,
      );
      return true;
    }
    if (reason !== undefined)
      notes.push(
        `tla-ts ${isComponent || isHook ? "renders" : "calls"} no ${shownName}${signatureText}: ${reason}`,
      );
    else if (isComponent)
      notes.push(
        `tla-ts renders ${shownName} as a React component with react-dom/server's renderToString, ${props === undefined ? "with no props" : `for each props value of ${printType(props.type)}`}${taking}, then mounts each that renders with react-dom/client and fires each click, change and submit a user can make on it`,
      );
    else if (isHook)
      notes.push(
        `tla-ts renders ${shownName} as a React hook, in a component that calls it${definition.node.parameters.length === 0 ? "" : " with each argument list"}, with react-dom/server's renderToString${signatureText}${taking}`,
      );
    else if (signatureText !== "" || taking !== "")
      notes.push(`tla-ts calls ${shownName}${signatureText}${taking}`);
    if (reason === undefined && leftOut.length > 0) {
      keptCounts.set(definition, kept);
      notes.push(...leftOut);
    }
    if (reason === undefined && propsPlan.kind === "narrowed") {
      notes.push(...getPropsNotes(shownName, propsPlan));
    }
    if (reason === undefined && isStep) steps.push(definition);
    return reason === undefined;
  });
  for (const [type, trees] of domainRows) {
    let kept = 0;
    for (const tree of trees) {
      if (tree.mask === 1 << tree.eagerRung) trees[kept++] = tree;
    }
    trees.length = kept;
    if (kept === 0) domainRows.delete(type);
  }
  for (const unplain of unplainExported) {
    const isAsync = (unplain.node.modifiers ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
    );
    notes.push(
      `tla-ts calls no ${unplain.name}: it is ${isAsync ? "an async generator" : "a generator"}`,
    );
  }
  for (const definition of called) {
    const findThis = (node: ts.Node): ts.Node | undefined => {
      if (node.kind === ts.SyntaxKind.ThisKeyword) return node;
      const outer = getOuterParts(node);
      return outer === undefined
        ? ts.forEachChild(node, findThis)
        : outer.map(findThis).find((found) => found !== undefined);
    };
    const found =
      definition.label === undefined || isArrowFunction(definition.node)
        ? undefined
        : ts.forEachChild(definition.body, findThis);
    if (found !== undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't call ${definition.label} as Node's callers do: its this is the object that each reads it from, or undefined`,
        found,
      );
    }
  }
  rung = RUNGS[0];
  const init: string[] = [];
  const next: string[] = [];
  const fairness: string[] = [];
  const predicates: string[] = [];
  const sections = new Map<string, string[]>(
    [
      "INVARIANTS",
      "PROPERTIES",
      "CONSTRAINTS",
      "ACTION_CONSTRAINTS",
      "VIEW",
      "POSTCONDITIONS",
      "ASSUME",
    ].map((section) => [section, []]),
  );
  const list = (section: string, name: string) => sections.get(section)?.push(name);
  for (const variable of variables) {
    const declaration = variable.declared.declaration;
    if (isVariableDeclaration(declaration) && declaration.initializer === undefined) {
      const variableNotes = assumed[RUNGS.indexOf(rung)];
      variableNotes.clear();
      const domain = findDomain(getType(declaration), { node: declaration.type });
      const taken = [...variableNotes].map(writeBoundNames);
      if (isInfinite(domain)) {
        notes.push(
          `tla-ts starts ${variable.declared.name} at undefined, as Node does: ${getMessage(domain)}`,
        );
      } else if (hasSampleNote(taken)) {
        notes.push(
          `tla-ts starts ${variable.declared.name} at undefined, as Node does: only a call's arguments take ${taken.join("; ")}`,
        );
      } else {
        init.push(`${variable.name} \\in ${writeBoundNames(domain)}`);
      }
    }
  }
  const quantify = (quantifier: string, bounds: string[], body: string) =>
    bounds.length === 0 ? body : `${quantifier} ${bounds.join(", ")} : ${body}`;
  const declareParameters = (definition: Exported) =>
    getParameters(definition).map((parameter) => ({
      ...parameter,
      tla: names.getFresh(parameter.name),
    }));
  const translateStep = (definition: Exported) => {
    const parameters = declareParameters(definition);
    const chosen = readStateGuards(definition, parameters);
    const head =
      parameters.length === 0
        ? definition.name
        : `${definition.name}(${parameters.map((parameter) => parameter.tla).join(", ")})`;
    const kind = definition.tags.has("strongFair")
      ? "SF_vars"
      : definition.tags.has("fair")
        ? "WF_vars"
        : undefined;
    if (parameters.length === 0) {
      next.push(head);
      if (kind !== undefined) fairness.push(`${kind}(${head})`);
      return;
    }
    const domains = parameters.map((parameter) =>
      chosen.has(parameter) ? GUARDED : getDomain(parameter),
    );
    const independent = parameters.flatMap((parameter, index) =>
      chosen.get(parameter) === true ? [] : [`${parameter.tla} \\in ${domains[index]}`],
    );
    const step = quantify(
      "\\E",
      independent,
      [...chosen]
        .filter((entry) => entry[1])
        .reduceRight(
          (inner, entry) =>
            `\\E ${parameters.find((parameter) => parameter === entry[0])?.tla} \\in ${GUARDED} : ${inner}`,
          head,
        ),
    );
    next.push(step);
    if (kind === undefined) return;
    const typeDomains = parameters.map((parameter, index) =>
      chosen.has(parameter)
        ? findDomain(parameter.type, { node: parameter.node.type })
        : domains[index],
    );
    const finite = typeDomains.flatMap((domain) =>
      isInfinite(domain) ? [] : [writeBoundNames(domain)],
    );
    if (finite.length < typeDomains.length) {
      fairness.push(`${kind}(${step})`);
      return;
    }
    const conditions = parameters.flatMap((parameter) =>
      chosen.has(parameter) ? [`${parameter.tla} \\in ${GUARDED}`] : [],
    );
    fairness.push(
      quantify(
        "\\A",
        parameters.map((parameter, index) => `${parameter.tla} \\in ${finite[index]}`),
        `${kind}(${[...conditions, head].join(" /\\ ")})`,
      ),
    );
  };
  const translateCall = (definition: Exported) => {
    const sites = callSites.get(definition.name);
    predicates.push(
      `${definition.name} == ${quantify(
        "\\A",
        sites === undefined
          ? declareParameters(definition).map(
              (parameter) => `${parameter.tla} \\in ${getDomain(parameter)}`,
            )
          : [`${names.getFresh("call")} \\in 1..${sites.length}`],
        "LET result == TRUE IN result = result",
      )}`,
    );
    list(
      !components.has(definition) &&
        !hooks.has(definition) &&
        readsState(definition.declaration, new Set([definition.declaration]))
        ? "INVARIANTS"
        : "ASSUME",
      definition.name,
    );
  };
  const prevConstBindings = new Set<string>();
  const constObjectNames = new Set(
    declarations.flatMap((declared) => {
      const declaration = declared.declaration;
      if (!isVariableDeclaration(declaration)) return [];
      if ((declaration.parent.flags & ts.NodeFlags.Const) === 0) return [];
      if (!isIdentifier(declaration.name)) return [];
      const initializer =
        declaration.initializer === undefined ? undefined : skipCasts(declaration.initializer);
      if (
        initializer !== undefined &&
        (isArrowFunction(initializer) ||
          isFunctionExpression(initializer) ||
          isClassExpression(initializer))
      ) {
        return [];
      }
      if (variables.some((variable) => variable.name === declared.name)) return [];
      return [declared.name];
    }),
  );
  const collectPrevConstRefs = (fn: ts.SignatureDeclaration) => {
    if (fn.parameters.length !== 1 || !isIdentifier(fn.parameters[0].name)) return;
    if (constObjectNames.size === 0) return;
    const paramSymbol = getSymbol(fn.parameters[0].name);
    if (paramSymbol === undefined) return;
    const visit = (child: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(child) &&
        isIdentifier(child.expression) &&
        getSymbol(child.expression) === paramSymbol &&
        constObjectNames.has(child.name.text)
      ) {
        prevConstBindings.add(child.name.text);
      } else if (
        ts.isElementAccessExpression(child) &&
        isIdentifier(child.expression) &&
        getSymbol(child.expression) === paramSymbol &&
        isStringLiteral(child.argumentExpression) &&
        constObjectNames.has(child.argumentExpression.text)
      ) {
        prevConstBindings.add(child.argumentExpression.text);
      }
      ts.forEachChild(child, visit);
    };
    if ("body" in fn && fn.body !== undefined) visit(fn.body);
  };
  const refinements: ModelRefinement[] = [];
  const translateProperty = (definition: Exported, tag: string) => {
    const node = definition.node;
    const hasPreviousState = tag === "always" || tag === "actionConstraint";
    if (hasPreviousState) collectPrevConstRefs(node);
    const isQuantified = TEMPORAL_TAGS.has(tag) || tag === "leadsTo";
    if (!hasPreviousState && !isQuantified && node.parameters.length > 0) {
      throw new TlaTypeScriptError(`@${tag} functions can't take parameters`, node.parameters[0]);
    }
    if (tag === "always" && node.parameters.length === 0) {
      throw new TlaTypeScriptError(
        "Remove @always: tla-ts checks an exported function without parameters in every state",
        node,
      );
    }
    if (
      hasPreviousState &&
      (node.parameters.length > 1 ||
        (node.parameters.length === 1 && !isIdentifier(node.parameters[0].name)))
    ) {
      throw new TlaTypeScriptError(
        "Take the state before the step as one parameter",
        node.parameters[0],
      );
    }
    const bounds = isQuantified
      ? declareParameters(definition).map(
          (parameter) => `${parameter.tla} \\in ${getDomain(parameter)}`,
        )
      : [];
    const define = (body: string) => predicates.push(`${definition.name} == ${body}`);
    const operator = TEMPORAL_TAGS.get(tag);
    if (operator !== undefined) {
      define(quantify("\\A", bounds, operator("TRUE")));
      list("PROPERTIES", definition.name);
    }
    if (tag === "leadsTo") {
      const target = (definition.tags.get("leadsTo") ?? "").split(/\s/)[0];
      if (!helpers.some((declared) => declared.name === target)) {
        throw new TlaTypeScriptError(`@leadsTo names an unknown function: ${target}`, node);
      }
      define(quantify("\\A", bounds, "TRUE ~> TRUE"));
      list("PROPERTIES", definition.name);
    }
    if (tag === "always") {
      define("[][TRUE]_vars");
      list("PROPERTIES", definition.name);
    }
    if (tag === "view") {
      if ((sections.get("VIEW")?.length ?? 0) > 0) {
        throw new TlaTypeScriptError("A model can have only one @view function", node);
      }
      define("TRUE");
      list("VIEW", definition.name);
    }
    if (tag === "refines") {
      const comment = (definition.tags.get("refines") ?? "").trim();
      const parts = comment === "" ? [] : comment.split(/\s+/);
      const target = parts[0];
      if (target === undefined || target === "") {
        throw new TlaTypeScriptError("@refines must name an abstract .tla or .tla.ts file", node);
      }
      refinements.push({ name: definition.name, target, spec: parts[1] });
      define("[][TRUE]_vars");
      list("PROPERTIES", definition.name);
    }
    const section = PREDICATE_TAGS.get(tag);
    if (section !== undefined) {
      define("TRUE");
      list(section, definition.name);
    }
  };
  const unsettled = new Set<string>();
  for (const definition of called) {
    boundIndexes.length = 0;
    rung = rungs.get(definition) ?? RUNGS[0];
    const tag = getTag(definition);
    if (tag !== undefined) {
      translateProperty(definition, tag);
      continue;
    }
    if (steps.includes(definition)) {
      translateStep(definition);
      continue;
    }
    if (hooks.has(definition)) {
      translateCall(definition);
      continue;
    }
    const returnType = getReturnType(definition);
    if (
      definition.node.parameters.length === 0 &&
      returnType !== undefined &&
      (returnType.flags & ts.TypeFlags.BooleanLike) === 0 &&
      ((returnType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
        (returnType.isUnion() &&
          returnType.types.some((inner) => (inner.flags & ts.TypeFlags.BooleanLike) !== 0)))
    ) {
      unsettled.add(definition.name);
    }
    const declaration = definition.declaration;
    const isBuilt =
      isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined &&
      isCallExpression(skipCasts(declaration.initializer));
    if (
      definition.node.parameters.length > 0 ||
      returnType === undefined ||
      (returnType.flags & ts.TypeFlags.BooleanLike) === 0 ||
      isBuilt
    ) {
      translateCall(definition);
      continue;
    }
    predicates.push(`${definition.name} == TRUE`);
    list("INVARIANTS", definition.name);
  }
  rung = RUNGS[0];
  const endless = findEndlessCount(sourceFile, checker, steps, (target) => {
    const symbol = isIdentifier(target) ? getSymbol(target) : undefined;
    const declaration = symbol?.valueDeclaration;
    const initializer =
      declaration !== undefined && isVariableDeclaration(declaration)
        ? declaration.initializer
        : undefined;
    const start =
      initializer !== undefined &&
      isPrefixUnaryExpression(initializer) &&
      initializer.operator === ts.SyntaxKind.MinusToken
        ? initializer.operand
        : initializer;
    return (
      symbol !== undefined &&
      stateSymbols.has(symbol) &&
      start !== undefined &&
      isNumericLiteral(start) &&
      Number.isSafeInteger(Number(start.text))
    );
  });
  const isChecking = [...sections.entries()].some(
    ([sectionName, innerNames]) => sectionName !== "VIEW" && innerNames.length > 0,
  );
  if (endless !== undefined && !isChecking) {
    throw new TlaTypeScriptError(
      `tla-ts can't check a model whose states never end: an action counts ${endless.getText()} on at each step, and the model checks nothing that could stop it`,
      endless,
    );
  }
  const isGuarded = next.some((step) => step.includes(GUARDED));
  const stateNames = variables.map((variable) => variable.name);
  const text = [
    "---- MODULE Frame ----",
    ...([...stateNames, ...(isGuarded ? [GUARDED] : [])].length === 0
      ? []
      : [`VARIABLES ${[...stateNames, ...(isGuarded ? [GUARDED] : [])].join(", ")}`]),
    `vars == <<${stateNames.join(", ")}>>`,
    `Init == ${junction("/\\", ["TRUE", ...init])}`,
    `Next == ${next.length === 0 ? "FALSE" : junction("\\/", next)}`,
    `Spec == ${junction("/\\", ["Init", "[][Next]_vars", ...fairness])}`,
    ...predicates,
    ...(sections.get("ASSUME") ?? []).map((name) => `ASSUME ${name}`),
    "====",
  ].join("\n");
  const config = [
    "SPECIFICATION Spec",
    ...[...sections].flatMap((entry) =>
      entry[0] === "ASSUME" || entry[1].length === 0
        ? []
        : [entry[0], ...entry[1].map((name) => `  ${name}`)],
    ),
    ...(exits.length > 0 ? ["CHECK_DEADLOCK FALSE"] : []),
  ].join("\n");
  const calledPaths = new Map<string, CalledPath>();
  for (const [field, constructor] of constructors) {
    calledPaths.set(field, {
      path: constructor.path,
      module: constructor.module,
      isNew: constructor.isNew,
      runner: constructor.runner,
    });
  }
  return {
    isScript: called.length === 0,
    exportCounts: hasExports(sourceFile, commonJs)
      ? {
          called: called.length,
          functions: exported.length + unplainExported.length,
          calledOnLiterals: callSites.size,
        }
      : undefined,
    text,
    source: parseModule(text),
    config,
    variables: stateNames.map((name): StateVariable => ({ name })),
    notes,
    bindings,
    imported,
    constructors: calledPaths,
    properties: new Set(
      exported.flatMap((definition) => (definition.label === undefined ? [] : [definition.name])),
    ),
    signatures: new Map(
      exported.flatMap((definition) =>
        definition.signature === undefined || definition.imported !== undefined
          ? []
          : [[getBindingName(definition.identifier), definition.node] as const],
      ),
    ),
    symmetric,
    refinements,
    prevConstBindings: [...prevConstBindings],
    unsettled,
    awaited: new Set(
      called.flatMap((definition) => (isAwaited(definition.node) ? [definition.name] : [])),
    ),
    returns: new Map(
      called
        .filter((definition) => !components.has(definition) && !hooks.has(definition))
        .flatMap(getReturnTerm),
    ),
    callSites,
    keptCounts: new Map([...keptCounts].map((entry) => [entry[0].name, entry[1]] as const)),
    endlessCount: endless?.getText(),
    components: new Set(
      called.flatMap((definition) => (components.has(definition) ? [definition.name] : [])),
    ),
    hooks: new Set(
      called.flatMap((definition) => (hooks.has(definition) ? [definition.name] : [])),
    ),
    exportIndexes: new Map(exported.map((definition, index) => [definition.name, index])),
    started: steps.flatMap((definition) => (isStarted(definition.node) ? [definition.name] : [])),
  };
};

const SYMMETRIC_METHODS = new Set([
  "add",
  "clear",
  "delete",
  "difference",
  "get",
  "has",
  "includes",
  "intersection",
  "isDisjointFrom",
  "isSubsetOf",
  "isSupersetOf",
  "pop",
  "push",
  "set",
  "symmetricDifference",
  "union",
]);

const SYMMETRIC_OPERATORS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.CommaToken,
]);

const findAsymmetry = (
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  types: readonly SymmetricType[],
  shouldCheckTypes: boolean,
) => {
  const named = new Set(types.flatMap((type) => type.values));
  const isExiting = !isProcessDeclared(sourceFile);
  const isWide = (type: ts.Type) =>
    (type.isUnion() ? type.types : [type]).some(
      (inner) =>
        (inner.flags &
          (ts.TypeFlags.String |
            ts.TypeFlags.TemplateLiteral |
            ts.TypeFlags.StringMapping |
            ts.TypeFlags.Any |
            ts.TypeFlags.Unknown |
            ts.TypeFlags.TypeVariable |
            ts.TypeFlags.Index |
            ts.TypeFlags.Conditional |
            ts.TypeFlags.Substitution)) !==
          0 ||
        ((inner.flags & ts.TypeFlags.Object) !== 0 &&
          (inner.getSymbol()?.name === "Object" ||
            (checker.getPropertiesOfType(inner).length === 0 &&
              inner.getCallSignatures().length === 0))),
    );
  const isStringy = (node: ts.Expression) => {
    const type = checker.getTypeAtLocation(node);
    return (
      isWide(type) ||
      (type.isUnion() ? type.types : [type]).some(
        (inner) => (inner.flags & ts.TypeFlags.StringLiteral) !== 0,
      )
    );
  };
  const isIndexed = (node: ts.Expression) => {
    const type = checker.getTypeAtLocation(node);
    return (
      isStringy(node) ||
      checker.isArrayLikeType(type) ||
      checker.getIndexInfoOfType(type, ts.IndexKind.Number) !== undefined ||
      type.getCallSignatures().length > 0
    );
  };
  const isInert = (node: ts.Expression): boolean =>
    isNumericLiteral(node) ||
    (isStringLiteral(node) && !named.has(node.text)) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    (isIdentifier(node) && node.text === "undefined") ||
    (isArrayLiteralExpression(node) && node.elements.length === 0) ||
    (isObjectLiteralExpression(node) && node.properties.length === 0) ||
    (isNewExpression(node) &&
      isIdentifier(node.expression) &&
      (node.expression.text === "Set" || node.expression.text === "Map") &&
      (node.arguments ?? []).length === 0);
  const isSymmetricLiteral = (node: ts.ObjectLiteralExpression) => {
    const keys = node.properties.map((property) =>
      isPropertyAssignment(property) &&
      (isIdentifier(property.name) || isStringLiteral(property.name)) &&
      isInert(property.initializer)
        ? property.name.text
        : undefined,
    );
    const texts = node.properties.map((property) =>
      isPropertyAssignment(property) ? property.initializer.getText() : undefined,
    );
    return types.some(
      (type) =>
        keys.length === type.values.length &&
        type.values.every((value) => keys.includes(value)) &&
        texts.every((text) => text !== undefined && text === texts[0]),
    );
  };
  const isNameOf = (node: ts.Identifier) =>
    isPropertyAccessExpression(node.parent) ||
    isPropertyAssignment(node.parent) ||
    isShorthandPropertyAssignment(node.parent) ||
    isBindingElement(node.parent) ||
    isMethodDeclaration(node.parent) ||
    isPropertyDeclaration(node.parent) ||
    isGetAccessorDeclaration(node.parent) ||
    isSetAccessorDeclaration(node.parent) ||
    isEnumMember(node.parent);
  const isModuleFunction = (node: ts.Expression) =>
    isIdentifier(node) &&
    (checker.getSymbolAtLocation(node)?.declarations ?? []).some(
      (declaration) =>
        declaration.getSourceFile() === sourceFile &&
        (isFunctionDeclaration(declaration) ||
          (isVariableDeclaration(declaration) &&
            (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
            declaration.initializer !== undefined &&
            (isArrowFunction(declaration.initializer) ||
              isFunctionExpression(declaration.initializer)))),
    );
  const isSymmetricMethod = (node: ts.Expression) => {
    if (!isPropertyAccessExpression(node) || !SYMMETRIC_METHODS.has(node.name.text)) {
      return false;
    }
    const type = checker.getTypeAtLocation(node.expression);
    return (type.isUnion() ? type.types : [type]).every((inner) =>
      ["Set", "ReadonlySet", "Map", "ReadonlyMap", "Array", "ReadonlyArray"].includes(
        inner.getSymbol()?.name ?? "",
      ),
    );
  };
  const visit = (node: ts.Node, isTopLevel: boolean): ts.Node | undefined => {
    if (
      isTypeNode(node) ||
      isTypeAliasDeclaration(node) ||
      isInterfaceDeclaration(node) ||
      (isObjectLiteralExpression(node) && isTopLevel && isSymmetricLiteral(node)) ||
      (isExiting && isProcessExit(node))
    ) {
      return undefined;
    }
    const isAsymmetric =
      ((isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) && named.has(node.text)) ||
      (isIdentifier(node) && named.has(node.text) && isNameOf(node)) ||
      (shouldCheckTypes &&
        ((isExpression(node) && isWide(checker.getTypeAtLocation(node))) ||
          isForInStatement(node) ||
          isForOfStatement(node) ||
          isSpreadElement(node) ||
          isSpreadAssignment(node) ||
          isArrayBindingPattern(node) ||
          (isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            isArrayLiteralExpression(node.left)) ||
          (isYieldExpression(node) && node.asteriskToken !== undefined) ||
          isTemplateExpression(node) ||
          isTaggedTemplateExpression(node) ||
          (isBinaryExpression(node) &&
            !SYMMETRIC_OPERATORS.has(node.operatorToken.kind) &&
            (isStringy(node.left) || isStringy(node.right))) ||
          ((isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node)) &&
            node.operator !== ts.SyntaxKind.ExclamationToken &&
            isStringy(node.operand)) ||
          (isPropertyAccessExpression(node) && isStringy(node.expression)) ||
          (isElementAccessExpression(node) &&
            isStringy(node.argumentExpression) &&
            isIndexed(node.expression)) ||
          (isCallExpression(node) &&
            !isModuleFunction(node.expression) &&
            !isSymmetricMethod(node.expression)) ||
          (isNewExpression(node) &&
            !(
              isIdentifier(node.expression) &&
              (node.expression.text === "Set" || node.expression.text === "Map")
            ))));
    return isAsymmetric
      ? node
      : ts.forEachChild(node, (child) =>
          visit(child, isTopLevel && !isFunctionLike(child) && !isClassLike(child)),
        );
  };
  return ts.forEachChild(sourceFile, (statement) => visit(statement, true));
};

const getUnnamedTypes = (
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  types: readonly SymmetricType[],
): readonly SymmetricType[] => {
  if (types.length === 0) return types;
  const found = findAsymmetry(sourceFile, checker, types, false);
  if (found === undefined) {
    return findAsymmetry(sourceFile, checker, types, true) === undefined ? types : [];
  }
  const named = isIdentifier(found) || isStringLiteralLike(found) ? found.text : undefined;
  return getUnnamedTypes(
    sourceFile,
    checker,
    types.filter((type) => !type.values.some((value) => value === named)),
  );
};

const getSymmetricTypes = (
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  tags: ReadonlyMap<ts.Node, Map<string, string>>,
) => {
  const candidates = sourceFile.statements.flatMap((statement): SymmetricType[] => {
    const isExplicit = tags.get(statement)?.has("symmetric") === true;
    if (!isTypeAliasDeclaration(statement)) return [];
    if (!isUnionTypeNode(statement.type)) {
      if (isExplicit) {
        throw new TlaTypeScriptError(
          "@symmetric requires a union of distinct string literals",
          statement,
        );
      }
      return [];
    }
    const values = statement.type.types.flatMap((member) =>
      isLiteralTypeNode(member) &&
      isStringLiteral(member.literal) &&
      /^[A-Za-z_$][\w$]*$/.test(member.literal.text) &&
      !(member.literal.text in Object.prototype)
        ? [member.literal.text]
        : [],
    );
    if (new Set(values).size !== statement.type.types.length || values.length < 2) {
      if (isExplicit) {
        throw new TlaTypeScriptError(
          "@symmetric requires a union of at least two distinct identifier string literals",
          statement,
        );
      }
      return [];
    }
    return [{ name: statement.name.text, values, explicit: isExplicit }];
  });
  const counts = new Map<string, number>();
  for (const value of candidates.flatMap((type) => type.values)) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const disjoint = candidates.filter((type) =>
    type.values.every((value) => counts.get(value) === 1),
  );
  const explicit = disjoint.filter((type) => type.explicit === true);
  const implicit = getUnnamedTypes(
    sourceFile,
    checker,
    disjoint.filter((type) => type.explicit !== true),
  );
  return [...explicit, ...implicit];
};

const getCounted = (
  statement: ts.Statement,
  isState: (target: ts.Expression) => boolean,
  getLiterals: (node: ts.Node) => ts.Type[] | undefined,
): ts.Expression | undefined => {
  if (isForInStatement(statement)) {
    const body = isBlock(statement.statement)
      ? statement.statement.statements
      : [statement.statement];
    const counted = body.map((inner) => getCounted(inner, isState, getLiterals));
    const object = statement.expression;
    const hasKey =
      isObjectLiteralExpression(object) &&
      object.properties.some(
        (property) =>
          isShorthandPropertyAssignment(property) ||
          (isPropertyAssignment(property) &&
            !isComputedPropertyName(property.name) &&
            property.name.text !== "__proto__"),
      );
    return hasKey && counted.length > 0 && !counted.includes(undefined) ? counted[0] : undefined;
  }
  const expression = isExpressionStatement(statement) ? statement.expression : undefined;
  const steps =
    expression !== undefined && isBinaryExpression(expression)
      ? getLiterals(expression.right)?.map((type) =>
          type.isNumberLiteral() && Number.isSafeInteger(type.value) ? type.value : 0,
        )
      : undefined;
  const target =
    expression !== undefined &&
    (isPrefixUnaryExpression(expression) || isPostfixUnaryExpression(expression)) &&
    (expression.operator === ts.SyntaxKind.PlusPlusToken ||
      expression.operator === ts.SyntaxKind.MinusMinusToken)
      ? expression.operand
      : expression !== undefined &&
          isBinaryExpression(expression) &&
          (expression.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken ||
            expression.operatorToken.kind === ts.SyntaxKind.MinusEqualsToken) &&
          steps !== undefined &&
          (steps.every((step) => step > 0) || steps.every((step) => step < 0))
        ? expression.left
        : undefined;
  return target !== undefined && isState(target) ? target : undefined;
};

const findEndlessCount = (
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  called: readonly Exported[],
  isState: (target: ts.Expression) => boolean,
): ts.Expression | undefined => {
  const isInertStatement = (statement: ts.Statement) =>
    isFunctionDeclaration(statement) ||
    isTypeAliasDeclaration(statement) ||
    isInterfaceDeclaration(statement) ||
    isImportDeclaration(statement) ||
    isExportDeclaration(statement) ||
    (isExpressionStatement(statement) && isStringLiteral(statement.expression)) ||
    (isVariableStatement(statement) &&
      statement.declarationList.declarations.every(
        (declaration) =>
          declaration.initializer === undefined || isInertValue(declaration.initializer),
      ));
  if (!sourceFile.statements.every(isInertStatement)) return undefined;
  // The values of a type that is a union of literals, which TLC takes each of.
  const getLiterals = (node: ts.Node) => {
    const type = checker.getTypeAtLocation(node);
    const types = type.isUnion() ? type.types : [type];
    return types.every(
      (inner) => inner.isLiteral() || (inner.flags & ts.TypeFlags.BooleanLiteral) !== 0,
    )
      ? types
      : undefined;
  };
  const counts = called.map((definition) =>
    !definition.node.parameters.every((parameter) => getLiterals(parameter.name) !== undefined)
      ? [undefined]
      : (isBlock(definition.body)
          ? definition.body.statements
          : [ts.factory.createExpressionStatement(definition.body)]
        ).map((statement) => getCounted(statement, isState, getLiterals)),
  );
  const counted = counts.flat().at(0);
  return counted === undefined || counts.some((count) => count.includes(undefined))
    ? undefined
    : counted;
};
