import ts from "@typescript/typescript6";
import { TlaTypeScriptError } from "../errors";
import { createJavaScriptFile, resolveModule } from "./common-js";
import { isJavaScriptFile } from "./context";
import { hasNonErasableSyntax } from "./spec/strip-types";
import { createSingleFileReadDirectory, getHostSystem, type ProgramSystem } from "./system";

const {
  isArrowFunction,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isBreakOrContinueStatement,
  isCallSignatureDeclaration,
  isClassDeclaration,
  isClassExpression,
  isClassLike,
  isConditionalExpression,
  isDecorator,
  isEnumDeclaration,
  isEnumMember,
  isExportAssignment,
  isExportDeclaration,
  isExportSpecifier,
  isForInStatement,
  isForOfStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isGetAccessorDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportSpecifier,
  isImportTypeNode,
  isInterfaceDeclaration,
  isIntersectionTypeNode,
  isJsxAttribute,
  isJsxClosingElement,
  isJsxElement,
  isJsxFragment,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isLabeledStatement,
  isLiteralTypeNode,
  isMetaProperty,
  isMethodDeclaration,
  isMethodSignature,
  isModuleDeclaration,
  isNamedExports,
  isNamedImports,
  isNamespaceExport,
  isNamespaceImport,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isParameter,
  isParenthesizedExpression,
  isParenthesizedTypeNode,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isPropertySignature,
  isQualifiedName,
  isReturnStatement,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isStringLiteral,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
  isTypeParameterDeclaration,
  isTypeReferenceNode,
  isUnionTypeNode,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVariableStatement,
} = ts;

const SK = ts.SyntaxKind;
const NF = ts.NodeFlags;
const forEachChild = ts.forEachChild;

const COMPILER_OPTIONS: ts.CompilerOptions = {
  strict: true,
  noEmit: true,
  allowJs: true,
  checkJs: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: ts.ModuleDetectionKind.Force,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  skipLibCheck: true,
  lib: ["lib.esnext.d.ts"],
  types: [],
};

const JAVASCRIPT_EXTENSIONS = new Set<string>([
  ts.Extension.Js,
  ts.Extension.Jsx,
  ts.Extension.Mjs,
  ts.Extension.Cjs,
]);

const DECLARATION_EXTENSIONS = new Set<string>([
  ts.Extension.Dts,
  ts.Extension.Dmts,
  ts.Extension.Dcts,
]);

interface SourceRedirectingHost {
  useSourceOfProjectReferenceRedirect: () => boolean;
}

const isTypeImport = (literal: ts.StringLiteralLike) => {
  const parent = literal.parent;
  const clause = isImportDeclaration(parent) ? parent.importClause : undefined;
  const bindings = clause?.namedBindings;
  return (
    (isLiteralTypeNode(parent) && isImportTypeNode(parent.parent)) ||
    (isExportDeclaration(parent) && parent.isTypeOnly) ||
    (clause !== undefined &&
      (clause.isTypeOnly ||
        (clause.name === undefined &&
          bindings !== undefined &&
          isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((element) => element.isTypeOnly))))
  );
};

const JSON_DECLARATIONS = {
  path: "/tla-ts/json.d.ts",
  text: 'declare module "*.json" { const value: any; export = value; }',
};

const CORE_PRELUDE = {
  path: "/tla-ts/core.d.ts",
  text: `interface Object {}
interface ObjectConstructor {
  keys(o: object): string[];
  values<T>(o: { [s: string]: T } | ArrayLike<T>): T[];
  entries<T>(o: { [s: string]: T } | ArrayLike<T>): [string, T][];
  fromEntries<T = any>(entries: Iterable<readonly [PropertyKey, T]>): { [k: string]: T };
  assign<T extends {}, U>(target: T, source: U): T & U;
  assign(target: object, ...sources: any[]): any;
  is(value1: any, value2: any): boolean;
  freeze<T>(o: T): Readonly<T>;
  hasOwn(o: object, v: PropertyKey): boolean;
}
declare var Object: ObjectConstructor;
interface Function {}
interface Boolean {}
interface BooleanConstructor { (value?: any): boolean; }
declare var Boolean: BooleanConstructor;
interface Number { toString(radix?: number): string; toFixed(fractionDigits?: number): string; }
interface NumberConstructor {
  (value?: any): number;
  isFinite(number: unknown): boolean;
  isInteger(number: unknown): boolean;
  isNaN(number: unknown): boolean;
  readonly MAX_SAFE_INTEGER: number;
  readonly MIN_SAFE_INTEGER: number;
  readonly MAX_VALUE: number;
  readonly MIN_VALUE: number;
  readonly POSITIVE_INFINITY: number;
  readonly NEGATIVE_INFINITY: number;
  readonly NaN: number;
}
declare var Number: NumberConstructor;
interface String {
  readonly length: number;
  [index: number]: string;
  charAt(pos: number): string;
  charCodeAt(index: number): number;
  slice(start?: number, end?: number): string;
  substring(start: number, end?: number): string;
  indexOf(searchString: string, position?: number): number;
  lastIndexOf(searchString: string, position?: number): number;
  includes(searchString: string, position?: number): boolean;
  startsWith(searchString: string, position?: number): boolean;
  endsWith(searchString: string, endPosition?: number): boolean;
  split(splitter: string | RegExp, limit?: number): string[];
  trim(): string;
  toLowerCase(): string;
  toUpperCase(): string;
  replace(searchValue: string | RegExp, replaceValue: string): string;
  replaceAll(searchValue: string | RegExp, replaceValue: string): string;
  repeat(count: number): string;
  padStart(maxLength: number, fillString?: string): string;
  padEnd(maxLength: number, fillString?: string): string;
}
interface StringConstructor { (value?: any): string; fromCharCode(...codes: number[]): string; }
declare var String: StringConstructor;
interface RegExp { test(string: string): boolean; exec(string: string): RegExpExecArray | null; }
interface RegExpExecArray extends Array<string> { index: number; input: string; }
interface Symbol { readonly description: string | undefined; }
interface SymbolConstructor { (description?: string | number): symbol; readonly iterator: unique symbol; }
declare var Symbol: SymbolConstructor;
interface BigInt {}
interface IArguments { [index: number]: any; length: number; }
interface ArrayLike<T> { readonly length: number; readonly [n: number]: T; }
interface IteratorYieldResult<TYield> { done?: false; value: TYield; }
interface IteratorReturnResult<TReturn> { done: true; value: TReturn; }
type IteratorResult<T, TReturn = any> = IteratorYieldResult<T> | IteratorReturnResult<TReturn>;
interface Iterator<T, TReturn = any, TNext = any> { next(...[value]: [] | [TNext]): IteratorResult<T, TReturn>; }
interface Iterable<T> { [Symbol.iterator](): Iterator<T>; }
interface IterableIterator<T> extends Iterator<T> { [Symbol.iterator](): IterableIterator<T>; }
interface Array<T> extends Iterable<T> {
  length: number;
  [n: number]: T;
  push(...items: T[]): number;
  pop(): T | undefined;
  shift(): T | undefined;
  unshift(...items: T[]): number;
  slice(start?: number, end?: number): T[];
  splice(start: number, deleteCount?: number, ...items: T[]): T[];
  concat(...items: (T | ReadonlyArray<T>)[]): T[];
  join(separator?: string): string;
  reverse(): T[];
  sort(compareFn?: (a: T, b: T) => number): this;
  indexOf(searchElement: T, fromIndex?: number): number;
  lastIndexOf(searchElement: T, fromIndex?: number): number;
  includes(searchElement: T, fromIndex?: number): boolean;
  every<S extends T>(predicate: (value: T, index: number, array: T[]) => value is S): this is S[];
  every(predicate: (value: T, index: number, array: T[]) => unknown): boolean;
  some(predicate: (value: T, index: number, array: T[]) => unknown): boolean;
  forEach(callbackfn: (value: T, index: number, array: T[]) => void): void;
  map<U>(callbackfn: (value: T, index: number, array: T[]) => U): U[];
  filter<S extends T>(predicate: (value: T, index: number, array: T[]) => value is S): S[];
  filter(predicate: (value: T, index: number, array: T[]) => unknown): T[];
  reduce(callbackfn: (previousValue: T, currentValue: T, currentIndex: number, array: T[]) => T): T;
  reduce(callbackfn: (previousValue: T, currentValue: T, currentIndex: number, array: T[]) => T, initialValue: T): T;
  reduce<U>(callbackfn: (previousValue: U, currentValue: T, currentIndex: number, array: T[]) => U, initialValue: U): U;
  find<S extends T>(predicate: (value: T, index: number, obj: T[]) => value is S): S | undefined;
  find(predicate: (value: T, index: number, obj: T[]) => unknown): T | undefined;
  findIndex(predicate: (value: T, index: number, obj: T[]) => unknown): number;
  flatMap<U>(callback: (value: T, index: number, array: T[]) => U | readonly U[]): U[];
  fill(value: T, start?: number, end?: number): this;
  at(index: number): T | undefined;
  entries(): IterableIterator<[number, T]>;
  keys(): IterableIterator<number>;
  values(): IterableIterator<T>;
}
interface ReadonlyArray<T> extends Iterable<T> {
  readonly length: number;
  readonly [n: number]: T;
  slice(start?: number, end?: number): T[];
  concat(...items: (T | ReadonlyArray<T>)[]): T[];
  join(separator?: string): string;
  indexOf(searchElement: T, fromIndex?: number): number;
  includes(searchElement: T, fromIndex?: number): boolean;
  every(predicate: (value: T, index: number, array: readonly T[]) => unknown): boolean;
  some(predicate: (value: T, index: number, array: readonly T[]) => unknown): boolean;
  forEach(callbackfn: (value: T, index: number, array: readonly T[]) => void): void;
  map<U>(callbackfn: (value: T, index: number, array: readonly T[]) => U): U[];
  filter<S extends T>(predicate: (value: T, index: number, array: readonly T[]) => value is S): S[];
  filter(predicate: (value: T, index: number, array: readonly T[]) => unknown): T[];
  reduce<U>(callbackfn: (previousValue: U, currentValue: T, currentIndex: number, array: readonly T[]) => U, initialValue: U): U;
  find(predicate: (value: T, index: number, obj: readonly T[]) => unknown): T | undefined;
  findIndex(predicate: (value: T, index: number, obj: readonly T[]) => unknown): number;
  at(index: number): T | undefined;
}
interface ArrayConstructor {
  new <T = any>(arrayLength?: number): T[];
  new <T>(...items: T[]): T[];
  isArray(arg: any): arg is any[];
  from<T>(iterable: Iterable<T> | ArrayLike<T>): T[];
  from<T, U>(iterable: Iterable<T> | ArrayLike<T>, mapfn: (v: T, k: number) => U): U[];
}
declare var Array: ArrayConstructor;
interface Map<K, V> extends Iterable<[K, V]> {
  readonly size: number;
  clear(): void;
  delete(key: K): boolean;
  forEach(callbackfn: (value: V, key: K, map: Map<K, V>) => void): void;
  get(key: K): V | undefined;
  has(key: K): boolean;
  set(key: K, value: V): this;
  entries(): IterableIterator<[K, V]>;
  keys(): IterableIterator<K>;
  values(): IterableIterator<V>;
}
interface ReadonlyMap<K, V> extends Iterable<[K, V]> {
  readonly size: number;
  get(key: K): V | undefined;
  has(key: K): boolean;
  entries(): IterableIterator<[K, V]>;
  keys(): IterableIterator<K>;
  values(): IterableIterator<V>;
}
interface MapConstructor {
  new <K = any, V = any>(entries?: readonly (readonly [K, V])[] | null): Map<K, V>;
  new <K = any, V = any>(iterable?: Iterable<readonly [K, V]> | null): Map<K, V>;
}
declare var Map: MapConstructor;
interface Set<T> extends Iterable<T> {
  readonly size: number;
  add(value: T): this;
  clear(): void;
  delete(value: T): boolean;
  forEach(callbackfn: (value: T, value2: T, set: Set<T>) => void): void;
  has(value: T): boolean;
  entries(): IterableIterator<[T, T]>;
  keys(): IterableIterator<T>;
  values(): IterableIterator<T>;
}
interface ReadonlySet<T> extends Iterable<T> {
  readonly size: number;
  has(value: T): boolean;
  entries(): IterableIterator<[T, T]>;
  keys(): IterableIterator<T>;
  values(): IterableIterator<T>;
}
interface SetConstructor {
  new <T = any>(values?: readonly T[] | null): Set<T>;
  new <T = any>(iterable?: Iterable<T> | null): Set<T>;
}
declare var Set: SetConstructor;
interface Promise<T> { then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2>; }
interface PromiseLike<T> { then<TResult1 = T, TResult2 = never>(onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): PromiseLike<TResult1 | TResult2>; }
interface Error { name: string; message: string; stack?: string; }
interface ErrorConstructor { new (message?: string): Error; (message?: string): Error; }
declare var Error: ErrorConstructor;
interface Math {
  abs(x: number): number;
  ceil(x: number): number;
  clz32(x: number): number;
  floor(x: number): number;
  imul(x: number, y: number): number;
  max(...values: number[]): number;
  min(...values: number[]): number;
  pow(x: number, y: number): number;
  round(x: number): number;
  sign(x: number): number;
  sqrt(x: number): number;
  trunc(x: number): number;
}
declare var Math: Math;
interface JSON { parse(text: string): any; stringify(value: any): string; }
declare var JSON: JSON;
interface Console { log(...data: any[]): void; error(...data: any[]): void; warn(...data: any[]): void; }
declare var console: Console;
declare var undefined: undefined;
declare var NaN: number;
declare var Infinity: number;
declare function isNaN(number: number): boolean;
declare function isFinite(number: number): boolean;
declare function parseInt(string: string, radix?: number): number;
declare function parseFloat(string: string): number;
type PropertyKey = string | number | symbol;
type Partial<T> = { [P in keyof T]?: T[P] };
type Required<T> = { [P in keyof T]-?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };
type Exclude<T, U> = T extends U ? never : T;
type Extract<T, U> = T extends U ? T : never;
type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>;
type NonNullable<T> = T & {};
type Parameters<T extends (...args: any) => any> = T extends (...args: infer P) => any ? P : never;
type ReturnType<T extends (...args: any) => any> = T extends (...args: any) => infer R ? R : any;
type Awaited<T> = T extends null | undefined ? T : T extends object & { then(onfulfilled: infer F, ...args: infer _): any } ? F extends (value: infer V, ...args: infer _) => any ? Awaited<V> : never : T;
`,
};

const FAST_PRELUDE_DISQUALIFIER =
  /\/\/\/\s*<reference\b|\bimport\b|\bexport\b[^;\n]*\bfrom\b|\bdeclare\s+(?:global|module)\b/;

const CORE_PRELUDE_GLOBALS = new Set([
  "Object",
  "Boolean",
  "Number",
  "String",
  "Symbol",
  "Array",
  "Map",
  "Set",
  "Error",
  "Math",
  "JSON",
  "console",
  "undefined",
  "NaN",
  "Infinity",
  "isNaN",
  "isFinite",
  "parseInt",
  "parseFloat",
  "arguments",
  "Promise",
]);

const CORE_PRELUDE_TYPES = new Set([
  "Object",
  "ObjectConstructor",
  "Function",
  "Boolean",
  "BooleanConstructor",
  "Number",
  "NumberConstructor",
  "String",
  "StringConstructor",
  "RegExp",
  "RegExpExecArray",
  "Symbol",
  "SymbolConstructor",
  "BigInt",
  "IArguments",
  "ArrayLike",
  "IteratorYieldResult",
  "IteratorReturnResult",
  "IteratorResult",
  "Iterator",
  "Iterable",
  "IterableIterator",
  "Array",
  "ReadonlyArray",
  "ArrayConstructor",
  "Map",
  "ReadonlyMap",
  "MapConstructor",
  "Set",
  "ReadonlySet",
  "SetConstructor",
  "Promise",
  "PromiseLike",
  "Error",
  "ErrorConstructor",
  "Math",
  "JSON",
  "Console",
  "PropertyKey",
  "Partial",
  "Required",
  "Readonly",
  "Pick",
  "Record",
  "Exclude",
  "Extract",
  "Omit",
  "NonNullable",
  "Parameters",
  "ReturnType",
  "Awaited",
]);

const CORE_PRELUDE_MEMBERS = new Set([
  "keys",
  "values",
  "entries",
  "fromEntries",
  "assign",
  "is",
  "freeze",
  "hasOwn",
  "toString",
  "toFixed",
  "isFinite",
  "isInteger",
  "isNaN",
  "MAX_SAFE_INTEGER",
  "MIN_SAFE_INTEGER",
  "MAX_VALUE",
  "MIN_VALUE",
  "POSITIVE_INFINITY",
  "NEGATIVE_INFINITY",
  "NaN",
  "length",
  "charAt",
  "charCodeAt",
  "slice",
  "substring",
  "indexOf",
  "lastIndexOf",
  "includes",
  "startsWith",
  "endsWith",
  "split",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "replace",
  "replaceAll",
  "repeat",
  "padStart",
  "padEnd",
  "fromCharCode",
  "test",
  "exec",
  "index",
  "input",
  "description",
  "iterator",
  "done",
  "value",
  "next",
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "concat",
  "join",
  "reverse",
  "sort",
  "every",
  "some",
  "forEach",
  "map",
  "filter",
  "reduce",
  "find",
  "findIndex",
  "flatMap",
  "fill",
  "at",
  "isArray",
  "from",
  "size",
  "clear",
  "delete",
  "get",
  "has",
  "set",
  "add",
  "then",
  "name",
  "message",
  "stack",
  "abs",
  "ceil",
  "clz32",
  "floor",
  "imul",
  "max",
  "min",
  "pow",
  "round",
  "sign",
  "sqrt",
  "trunc",
  "parse",
  "stringify",
  "log",
  "error",
  "warn",
]);

const isCoveredByCorePrelude = (sourceFile: ts.SourceFile): boolean => {
  const localDecls = new Set<string>();
  let isSupported = true;
  const collectDecls = (node: ts.Node): void => {
    if (!isSupported) return;
    if (isFunctionLike(node) && "asteriskToken" in node && node.asteriskToken !== undefined) {
      isSupported = false;
      return;
    }
    if (isForOfStatement(node) && node.awaitModifier !== undefined) {
      isSupported = false;
      return;
    }
    if (isVariableDeclarationList(node) && (node.flags & NF.Using) !== 0) {
      isSupported = false;
      return;
    }
    if (isDecorator(node) || isMetaProperty(node)) {
      isSupported = false;
      return;
    }
    if (
      isVariableDeclaration(node) ||
      isParameter(node) ||
      isBindingElement(node) ||
      isFunctionDeclaration(node) ||
      isFunctionExpression(node) ||
      isClassDeclaration(node) ||
      isClassExpression(node) ||
      isInterfaceDeclaration(node) ||
      isTypeAliasDeclaration(node) ||
      isTypeParameterDeclaration(node) ||
      isEnumDeclaration(node) ||
      isEnumMember(node) ||
      isPropertyDeclaration(node) ||
      isPropertySignature(node) ||
      isPropertyAssignment(node) ||
      isShorthandPropertyAssignment(node) ||
      isMethodDeclaration(node) ||
      isMethodSignature(node) ||
      isGetAccessorDeclaration(node) ||
      isSetAccessorDeclaration(node)
    ) {
      const name = node.name;
      if (name !== undefined && isIdentifier(name)) localDecls.add(name.text);
    } else if (isLabeledStatement(node)) {
      localDecls.add(node.label.text);
    }
    forEachChild(node, collectDecls);
  };
  collectDecls(sourceFile);
  if (!isSupported) return false;
  let isCovered = true;
  const checkRefs = (node: ts.Node): void => {
    if (!isCovered) return;
    if (isTypeReferenceNode(node)) {
      const typeName = node.typeName;
      if (isQualifiedName(typeName)) {
        isCovered = false;
        return;
      }
      if (!localDecls.has(typeName.text) && !CORE_PRELUDE_TYPES.has(typeName.text)) {
        isCovered = false;
        return;
      }
    } else if (isPropertyAccessExpression(node)) {
      const propName = node.name.text;
      if (!localDecls.has(propName) && !CORE_PRELUDE_MEMBERS.has(propName)) {
        isCovered = false;
        return;
      }
      checkRefs(node.expression);
      return;
    } else if (isIdentifier(node)) {
      const parent = node.parent;
      const isDeclOrLabel =
        (isPropertyAssignment(parent) && parent.name === node) ||
        (isPropertySignature(parent) && parent.name === node) ||
        (isPropertyDeclaration(parent) && parent.name === node) ||
        (isMethodDeclaration(parent) && parent.name === node) ||
        (isMethodSignature(parent) && parent.name === node) ||
        (isGetAccessorDeclaration(parent) && parent.name === node) ||
        (isSetAccessorDeclaration(parent) && parent.name === node) ||
        (isLabeledStatement(parent) && parent.label === node) ||
        (isBreakOrContinueStatement(parent) && parent.label === node) ||
        (isTypeReferenceNode(parent) && parent.typeName === node);
      if (!isDeclOrLabel && !localDecls.has(node.text) && !CORE_PRELUDE_GLOBALS.has(node.text)) {
        isCovered = false;
        return;
      }
    }
    forEachChild(node, checkRefs);
  };
  checkRefs(sourceFile);
  return isCovered;
};

const FAST_IMPORT_DISQUALIFIER =
  /\/\/\/\s*<reference\b|\bexport\b[^;\n]*\bfrom\b|\bdeclare\s+(?:global|module)\b|\bimport\s*\(/;

const hasModifierKind = (node: ts.Node, kind: ts.SyntaxKind) => {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  if (modifiers === undefined) return false;
  for (let index = 0; index < modifiers.length; index++) {
    if (modifiers[index].kind === kind) return true;
  }
  return false;
};

const isExplicitlyTypedFunction = (
  node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression,
) => node.type !== undefined && node.parameters.every((parameter) => parameter.type !== undefined);

const isSafeObjectPropsType = (node: ts.TypeNode): boolean => {
  if (isParenthesizedTypeNode(node)) return isSafeObjectPropsType(node.type);
  if (isTypeLiteralNode(node)) {
    return node.members.every((member) => !isCallSignatureDeclaration(member));
  }
  if (isUnionTypeNode(node) || isIntersectionTypeNode(node)) {
    return node.types.every(
      (member) =>
        member.kind === SK.UndefinedKeyword ||
        (isLiteralTypeNode(member) && member.literal.kind === SK.NullKeyword) ||
        isSafeObjectPropsType(member),
    );
  }
  return false;
};

const isJsxNode = (node: ts.Expression): boolean => {
  const inner = isParenthesizedExpression(node) ? node.expression : node;
  return (
    isJsxElement(inner) ||
    isJsxSelfClosingElement(inner) ||
    isJsxFragment(inner) ||
    (isConditionalExpression(inner) && (isJsxNode(inner.whenTrue) || isJsxNode(inner.whenFalse))) ||
    (isBinaryExpression(inner) &&
      (inner.operatorToken.kind === SK.AmpersandAmpersandToken ||
        inner.operatorToken.kind === SK.BarBarToken ||
        inner.operatorToken.kind === SK.QuestionQuestionToken) &&
      (isJsxNode(inner.left) || isJsxNode(inner.right)))
  );
};

const isSafeReactReturnExpression = (node: ts.Expression): boolean => {
  const inner = isParenthesizedExpression(node) ? node.expression : node;
  if (
    isJsxElement(inner) ||
    isJsxSelfClosingElement(inner) ||
    isJsxFragment(inner) ||
    inner.kind === SK.NullKeyword ||
    inner.kind === SK.TrueKeyword ||
    inner.kind === SK.FalseKeyword ||
    isStringLiteral(inner) ||
    isNoSubstitutionTemplateLiteral(inner) ||
    isNumericLiteral(inner) ||
    (isIdentifier(inner) && inner.text === "undefined")
  ) {
    return true;
  }
  if (isConditionalExpression(inner)) {
    return (
      isSafeReactReturnExpression(inner.whenTrue) && isSafeReactReturnExpression(inner.whenFalse)
    );
  }
  if (
    isBinaryExpression(inner) &&
    (inner.operatorToken.kind === SK.AmpersandAmpersandToken ||
      inner.operatorToken.kind === SK.BarBarToken ||
      inner.operatorToken.kind === SK.QuestionQuestionToken)
  ) {
    return (
      (inner.operatorToken.kind === SK.AmpersandAmpersandToken &&
        isSafeReactReturnExpression(inner.right)) ||
      (isSafeReactReturnExpression(inner.left) && isSafeReactReturnExpression(inner.right))
    );
  }
  return false;
};

const isUnambiguousJsxBody = (body: ts.ConciseBody): boolean => {
  if (!isBlock(body)) return isJsxNode(body) && isSafeReactReturnExpression(body);
  let hasJsx = false;
  let isSafe = true;
  const visit = (node: ts.Node): void => {
    if (!isSafe) return;
    if (isFunctionLike(node) || isClassLike(node)) return;
    if (isReturnStatement(node)) {
      const expression = node.expression;
      if (expression !== undefined) {
        if (!isSafeReactReturnExpression(expression)) {
          isSafe = false;
          return;
        }
        if (isJsxNode(expression)) hasJsx = true;
      }
      return;
    }
    if (node.kind <= SK.LastToken) return;
    forEachChild(node, visit);
  };
  for (const statement of body.statements) visit(statement);
  return isSafe && hasJsx;
};

const isSafeReactComponentFunction = (
  node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression,
  isTsx: boolean,
): boolean => {
  if (!isTsx || node.type !== undefined) return false;
  if (hasModifierKind(node, SK.AsyncKeyword)) return false;
  if ("asteriskToken" in node && node.asteriskToken !== undefined) return false;
  if (node.parameters.length > 1) return false;
  if (node.parameters.length === 1) {
    const param = node.parameters[0];
    if (param.dotDotDotToken !== undefined || param.type === undefined) return false;
    if (!isSafeObjectPropsType(param.type)) return false;
  }
  return node.body !== undefined && isUnambiguousJsxBody(node.body);
};

const hasCountedMutation = (body: ts.ConciseBody): boolean => {
  let hasMutation = false;
  const visit = (node: ts.Node): void => {
    if (hasMutation || node.kind <= SK.LastToken) return;
    if (
      isForInStatement(node) ||
      ((isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node)) &&
        (node.operator === SK.PlusPlusToken || node.operator === SK.MinusMinusToken)) ||
      (isBinaryExpression(node) &&
        (node.operatorToken.kind === SK.PlusEqualsToken ||
          node.operatorToken.kind === SK.MinusEqualsToken))
    ) {
      hasMutation = true;
      return;
    }
    forEachChild(node, visit);
  };
  visit(body);
  return hasMutation;
};

const isSymmetricTypeAlias = (statement: ts.TypeAliasDeclaration): boolean =>
  isUnionTypeNode(statement.type) &&
  statement.type.types.length > 0 &&
  statement.type.types.every(
    (member) => isLiteralTypeNode(member) && isStringLiteral(member.literal),
  );

const canUseCorePreludeWithImports = (sourceFile: ts.SourceFile): boolean => {
  if (sourceFile.typeReferenceDirectives.length > 0) return false;
  const isTsx = /\.[jt]sx$/.test(sourceFile.fileName);
  const importedNames = new Set<string>();
  const localDecls = new Set<string>();
  const exportedNames = new Set<string>();
  const exportedNodes: ts.Node[] = [];
  const relaxedExportedNodes: {
    names: string[];
    annotationNodes: ts.Node[];
    node: ts.Node;
    isComponent: boolean;
  }[] = [];
  const typeNodes: ts.Node[] = [];
  const explicitDecls: { names: string[]; annotationNodes: ts.Node[] }[] = [];
  const unannotatedDecls: { names: string[]; node: ts.Node }[] = [];
  let hasSymmetricCandidate = false;
  let hasComponentExport = false;

  for (const statement of sourceFile.statements) {
    if (isImportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier;
      const clause = statement.importClause;
      if (
        !isStringLiteral(specifier) ||
        /^\.\.?\//.test(specifier.text) ||
        specifier.text.endsWith(".json") ||
        clause === undefined ||
        clause.isTypeOnly
      ) {
        return false;
      }
      if (clause.name !== undefined) {
        if (CORE_PRELUDE_GLOBALS.has(clause.name.text)) return false;
        importedNames.add(clause.name.text);
      }
      const bindings = clause.namedBindings;
      if (bindings !== undefined) {
        if (isNamespaceImport(bindings)) {
          if (CORE_PRELUDE_GLOBALS.has(bindings.name.text)) return false;
          importedNames.add(bindings.name.text);
        } else {
          for (const element of bindings.elements) {
            if (element.isTypeOnly) return false;
            if (CORE_PRELUDE_GLOBALS.has(element.name.text)) return false;
            importedNames.add(element.name.text);
          }
        }
      }
      continue;
    }
    if (
      isImportEqualsDeclaration(statement) ||
      isExportAssignment(statement) ||
      isModuleDeclaration(statement) ||
      hasModifierKind(statement, SK.DefaultKeyword)
    ) {
      return false;
    }
    if (isExportDeclaration(statement)) {
      if (
        statement.isTypeOnly ||
        statement.moduleSpecifier !== undefined ||
        statement.exportClause === undefined ||
        !isNamedExports(statement.exportClause)
      ) {
        return false;
      }
      for (const element of statement.exportClause.elements) {
        if (element.isTypeOnly) return false;
        const target = (element.propertyName ?? element.name).text;
        if (importedNames.has(target)) return false;
        exportedNames.add(target);
      }
      continue;
    }
    const isExported = hasModifierKind(statement, SK.ExportKeyword);
    if (
      isTypeAliasDeclaration(statement) ||
      isInterfaceDeclaration(statement) ||
      isEnumDeclaration(statement)
    ) {
      if (isTypeAliasDeclaration(statement) && isSymmetricTypeAlias(statement)) {
        hasSymmetricCandidate = true;
      }
      localDecls.add(statement.name.text);
      typeNodes.push(statement);
      continue;
    }
    if (isFunctionDeclaration(statement)) {
      if (statement.name === undefined || statement.body === undefined) return false;
      const name = statement.name.text;
      localDecls.add(name);
      if (isExported) {
        if (/^use[A-Z0-9]/.test(name)) return false;
        exportedNames.add(name);
        if (
          isExplicitlyTypedFunction(statement) &&
          statement.parameters.length === 0 &&
          !hasCountedMutation(statement.body)
        ) {
          relaxedExportedNodes.push({
            names: [name],
            annotationNodes: statement.type === undefined ? [] : [statement.type],
            node: statement,
            isComponent: false,
          });
        } else if (isSafeReactComponentFunction(statement, isTsx)) {
          hasComponentExport = true;
          const param = statement.parameters[0];
          relaxedExportedNodes.push({
            names: [name],
            annotationNodes:
              param === undefined
                ? []
                : [
                    ...(param.type === undefined ? [] : [param.type]),
                    ...(param.initializer === undefined ? [] : [param.initializer]),
                  ],
            node: statement,
            isComponent: true,
          });
        } else {
          exportedNodes.push(statement);
        }
      } else if (isExplicitlyTypedFunction(statement)) {
        explicitDecls.push({
          names: [name],
          annotationNodes: [
            ...statement.parameters.flatMap((parameter) =>
              parameter.type === undefined ? [] : [parameter.type],
            ),
            ...(statement.type === undefined ? [] : [statement.type]),
          ],
        });
      } else {
        unannotatedDecls.push({ names: [name], node: statement });
      }
      continue;
    }
    if (isVariableStatement(statement)) {
      if (hasModifierKind(statement, SK.DeclareKeyword)) return false;
      for (const declaration of statement.declarationList.declarations) {
        if (!isIdentifier(declaration.name)) return false;
        const name = declaration.name.text;
        localDecls.add(name);
        if (isExported) {
          if (/^use[A-Z0-9]/.test(name)) return false;
          exportedNames.add(name);
          const init = declaration.initializer;
          if (
            declaration.type === undefined &&
            init !== undefined &&
            (isArrowFunction(init) || isFunctionExpression(init)) &&
            isExplicitlyTypedFunction(init) &&
            init.parameters.length === 0 &&
            !hasCountedMutation(init.body)
          ) {
            relaxedExportedNodes.push({
              names: [name],
              annotationNodes: init.type === undefined ? [] : [init.type],
              node: declaration,
              isComponent: false,
            });
          } else if (
            declaration.type === undefined &&
            init !== undefined &&
            (isArrowFunction(init) || isFunctionExpression(init)) &&
            isSafeReactComponentFunction(init, isTsx)
          ) {
            hasComponentExport = true;
            const param = init.parameters[0];
            relaxedExportedNodes.push({
              names: [name],
              annotationNodes:
                param === undefined
                  ? []
                  : [
                      ...(param.type === undefined ? [] : [param.type]),
                      ...(param.initializer === undefined ? [] : [param.initializer]),
                    ],
              node: declaration,
              isComponent: true,
            });
          } else {
            exportedNodes.push(declaration);
          }
        } else if (declaration.type !== undefined) {
          explicitDecls.push({ names: [name], annotationNodes: [declaration.type] });
        } else if (
          declaration.initializer !== undefined &&
          (isArrowFunction(declaration.initializer) ||
            isFunctionExpression(declaration.initializer)) &&
          isExplicitlyTypedFunction(declaration.initializer)
        ) {
          const initializerFunction = declaration.initializer;
          explicitDecls.push({
            names: [name],
            annotationNodes: [
              ...initializerFunction.parameters.flatMap((parameter) =>
                parameter.type === undefined ? [] : [parameter.type],
              ),
              ...(initializerFunction.type === undefined ? [] : [initializerFunction.type]),
            ],
          });
        } else {
          unannotatedDecls.push({ names: [name], node: declaration });
        }
      }
      continue;
    }
    if (isClassDeclaration(statement)) return false;
    unannotatedDecls.push({ names: [], node: statement });
  }

  if (exportedNames.size === 0 || (importedNames.size === 0 && !hasComponentExport)) return false;
  for (const name of exportedNames) {
    if (!localDecls.has(name)) return false;
  }

  const isNodeCovered = (rootNode: ts.Node, forbidden: ReadonlySet<string>): boolean => {
    const innerDecls = new Set<string>(localDecls);
    let isSupported = true;
    const collectInner = (node: ts.Node): void => {
      if (!isSupported) return;
      if (
        isJsxElement(node) ||
        isJsxSelfClosingElement(node) ||
        isJsxFragment(node) ||
        isDecorator(node) ||
        isMetaProperty(node) ||
        isImportTypeNode(node)
      ) {
        isSupported = false;
        return;
      }
      if (isFunctionLike(node) && "asteriskToken" in node && node.asteriskToken !== undefined) {
        isSupported = false;
        return;
      }
      if (isForOfStatement(node) && node.awaitModifier !== undefined) {
        isSupported = false;
        return;
      }
      if (isVariableDeclarationList(node) && (node.flags & NF.Using) !== 0) {
        isSupported = false;
        return;
      }
      if (
        isVariableDeclaration(node) ||
        isParameter(node) ||
        isBindingElement(node) ||
        isFunctionDeclaration(node) ||
        isFunctionExpression(node) ||
        isTypeParameterDeclaration(node) ||
        isPropertySignature(node) ||
        isPropertyAssignment(node) ||
        isShorthandPropertyAssignment(node) ||
        isMethodDeclaration(node) ||
        isMethodSignature(node)
      ) {
        if (node.name !== undefined && isIdentifier(node.name)) innerDecls.add(node.name.text);
      } else if (isLabeledStatement(node)) {
        innerDecls.add(node.label.text);
      }
      forEachChild(node, collectInner);
    };
    collectInner(rootNode);
    if (!isSupported) return false;
    let isCovered = true;
    const check = (node: ts.Node): void => {
      if (!isCovered) return;
      if (isTypeReferenceNode(node)) {
        const typeName = node.typeName;
        if (isQualifiedName(typeName)) {
          isCovered = false;
          return;
        }
        if (
          forbidden.has(typeName.text) ||
          (!innerDecls.has(typeName.text) && !CORE_PRELUDE_TYPES.has(typeName.text))
        ) {
          isCovered = false;
          return;
        }
      } else if (isPropertyAccessExpression(node)) {
        const propName = node.name.text;
        if (!innerDecls.has(propName) && !CORE_PRELUDE_MEMBERS.has(propName)) {
          isCovered = false;
          return;
        }
        check(node.expression);
        return;
      } else if (isIdentifier(node)) {
        const parent = node.parent;
        const isDeclOrLabel =
          (isPropertyAssignment(parent) && parent.name === node) ||
          (isPropertySignature(parent) && parent.name === node) ||
          (isPropertyDeclaration(parent) && parent.name === node) ||
          (isMethodDeclaration(parent) && parent.name === node) ||
          (isMethodSignature(parent) && parent.name === node) ||
          (isGetAccessorDeclaration(parent) && parent.name === node) ||
          (isSetAccessorDeclaration(parent) && parent.name === node) ||
          (isLabeledStatement(parent) && parent.label === node) ||
          (isBreakOrContinueStatement(parent) && parent.label === node) ||
          (isTypeReferenceNode(parent) && parent.typeName === node);
        if (!isDeclOrLabel) {
          if (
            forbidden.has(node.text) ||
            (!innerDecls.has(node.text) && !CORE_PRELUDE_GLOBALS.has(node.text))
          ) {
            isCovered = false;
            return;
          }
        }
      }
      forEachChild(node, check);
    };
    check(rootNode);
    return isCovered;
  };

  const forbidden = new Set<string>(importedNames);
  if (hasSymmetricCandidate) {
    for (const entry of relaxedExportedNodes) exportedNodes.push(entry.node);
  } else {
    for (const entry of relaxedExportedNodes) {
      if (entry.isComponent) {
        for (const name of entry.names) forbidden.add(name);
      }
      explicitDecls.push({ names: entry.names, annotationNodes: entry.annotationNodes });
    }
  }
  let isChanged = true;
  while (isChanged) {
    isChanged = false;
    for (const entry of unannotatedDecls) {
      if (entry.names.length > 0 && forbidden.has(entry.names[0])) continue;
      if (!isNodeCovered(entry.node, forbidden)) {
        if (entry.names.length === 0) return false;
        for (const name of entry.names) {
          if (exportedNames.has(name)) return false;
          if (!forbidden.has(name)) {
            forbidden.add(name);
            isChanged = true;
          }
        }
      }
    }
  }

  for (const node of typeNodes) {
    if (!isNodeCovered(node, forbidden)) return false;
  }
  for (const entry of explicitDecls) {
    for (const node of entry.annotationNodes) {
      if (!isNodeCovered(node, forbidden)) return false;
    }
  }
  for (const node of exportedNodes) {
    if (!isNodeCovered(node, forbidden)) return false;
  }
  for (const entry of unannotatedDecls) {
    if (entry.names.some((name) => exportedNames.has(name))) {
      if (!isNodeCovered(entry.node, forbidden)) return false;
    }
  }
  return true;
};

const tryCreateFastProgram = (
  root: string,
  rootText: string,
  options: ts.CompilerOptions,
  system: ProgramSystem,
): ts.Program | undefined => {
  if (options.noLib === true) return undefined;
  const isSimpleCandidate = !/\.[jt]sx$/.test(root) && !FAST_PRELUDE_DISQUALIFIER.test(rootText);
  const isImportCandidate =
    !isSimpleCandidate && /\.[cm]?tsx?$/.test(root) && !FAST_IMPORT_DISQUALIFIER.test(rootText);
  if (!isSimpleCandidate && !isImportCandidate) return undefined;
  const rootFile = createFile(
    root,
    rootText,
    { languageVersion: ts.ScriptTarget.ESNext, jsDocParsingMode: ts.JSDocParsingMode.ParseAll },
    system,
  );
  if (isImportCandidate && !canUseCorePreludeWithImports(rootFile)) return undefined;
  const preludeFile = ts.createSourceFile(
    CORE_PRELUDE.path,
    CORE_PRELUDE.text,
    LIBRARY_PARSE_OPTIONS,
    true,
  );
  const fastOptions: ts.CompilerOptions = {
    ...options,
    noLib: true,
    lib: undefined,
    types: [],
    jsx: ts.JsxEmit.Preserve,
    jsxImportSource: undefined,
  };
  const fastHost: ts.CompilerHost = {
    getSourceFile: (fileName) => {
      if (fileName === root) return rootFile;
      if (fileName === CORE_PRELUDE.path) return preludeFile;
      return undefined;
    },
    getDefaultLibFileName: () => CORE_PRELUDE.path,
    getDefaultLibLocation: () => "",
    writeFile: () => undefined,
    getCurrentDirectory: () => "",
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fileName) => fileName === root || fileName === CORE_PRELUDE.path,
    readFile: (fileName) =>
      fileName === root ? rootText : fileName === CORE_PRELUDE.path ? CORE_PRELUDE.text : undefined,
  };
  const program = ts.createProgram({
    rootNames: [root, CORE_PRELUDE.path],
    options: fastOptions,
    host: fastHost,
  });
  if (isImportCandidate || isCoveredByCorePrelude(rootFile)) return program;
  return program.getSemanticDiagnostics(rootFile).length === 0 ? program : undefined;
};

// The extension of a file that Node loads as JavaScript or JSON.
const getExtension = (path: string) =>
  [
    ts.Extension.Js,
    ts.Extension.Mjs,
    ts.Extension.Cjs,
    ts.Extension.Json,
    ts.Extension.Ts,
    ts.Extension.Mts,
    ts.Extension.Cts,
  ].find((extension) => path.endsWith(extension));

const createLibraryHost = (libraries: ReadonlyMap<string, string>): ts.CompilerHost => ({
  getSourceFile: (fileName, languageVersion) => {
    const text = libraries.get(fileName);
    return text === undefined ? undefined : ts.createSourceFile(fileName, text, languageVersion);
  },
  getDefaultLibFileName: (options) => ts.getDefaultLibFileName(options),
  getDefaultLibLocation: () => "",
  writeFile: () => undefined,
  getCurrentDirectory: () => "",
  getCanonicalFileName: (fileName) => fileName,
  useCaseSensitiveFileNames: () => true,
  getNewLine: () => "\n",
  fileExists: (fileName) => libraries.has(fileName),
  readFile: (fileName) => libraries.get(fileName),
});

const getNamedLibraries = (
  options: ts.CompilerOptions,
  libraries: ReadonlyMap<string, string>,
): string[] => {
  const named = new Set<string>();
  const add = (fileName: string) => {
    if (named.has(fileName)) return;
    named.add(fileName);
    for (const match of (libraries.get(fileName) ?? "").matchAll(/<reference lib="([^"]+)"/g)) {
      add(`lib.${match[1]}.d.ts`);
    }
  };
  if (options.noLib !== true)
    for (const item of options.lib ?? [ts.getDefaultLibFileName(options)]) add(item);
  return [...named];
};

const checkLibraries = (options: ts.CompilerOptions, libraries: ReadonlyMap<string, string>) => {
  const missing = getNamedLibraries(options, libraries).find((name) => !libraries.has(name));
  if (missing !== undefined) {
    throw new TlaTypeScriptError(
      `tla-ts can't read the declaration file ${missing}, which the project's options name, as the host gives no text of it`,
    );
  }
};

export interface Library {
  files: Map<string, ts.SourceFile>;
  texts: ReadonlyMap<string, string> | undefined;
}

const LIBRARY_PARSE_OPTIONS: ts.CreateSourceFileOptions = {
  languageVersion: ts.ScriptTarget.ESNext,
  jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
};

export const createLibrary = (texts: ReadonlyMap<string, string>): Library => ({
  files: new Map(),
  texts,
});

let defaultLibrary: Library | undefined;
const getDefaultLibrary = () => (defaultLibrary ??= { files: new Map(), texts: undefined });

export const getDomDeclarationText = (library: Library = getDefaultLibrary()) => {
  const host =
    library.texts !== undefined
      ? createLibraryHost(library.texts)
      : ts.sys === undefined
        ? undefined
        : ts.createCompilerHost(COMPILER_OPTIONS);
  const location = host?.getDefaultLibLocation?.() ?? "";
  const fileName = location === "" ? "lib.dom.d.ts" : `${location}/lib.dom.d.ts`;
  const known = library.files.get(fileName);
  if (known !== undefined) return known.text;
  const text = host?.readFile(fileName);
  if (text === undefined) {
    throw new TlaTypeScriptError(
      "tla-ts can't read the declaration file lib.dom.d.ts, which lists what its DOM model leaves out, as the host gives no text of it",
    );
  }
  return text;
};

export const getDomDeclarations = (library: Library = getDefaultLibrary()) => {
  const host =
    library.texts !== undefined
      ? createLibraryHost(library.texts)
      : ts.sys === undefined
        ? undefined
        : ts.createCompilerHost(COMPILER_OPTIONS);
  const location = host?.getDefaultLibLocation?.() ?? "";
  const fileName = location === "" ? "lib.dom.d.ts" : `${location}/lib.dom.d.ts`;
  const known = library.files.get(fileName);
  if (known !== undefined) return known;
  const file = host?.getSourceFile(fileName, LIBRARY_PARSE_OPTIONS);
  if (file === undefined) {
    throw new TlaTypeScriptError(
      "tla-ts can't read the declaration file lib.dom.d.ts, which lists what its DOM model leaves out, as the host gives no text of it",
    );
  }
  library.files.set(fileName, file);
  return file;
};

const createFile = (
  fileName: string,
  text: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  system: ProgramSystem,
) =>
  isJavaScriptFile(fileName)
    ? createJavaScriptFile(fileName, text, languageVersion, system)
    : ts.createSourceFile(fileName, text, languageVersion, true);

const resolveLiteral = (
  literal: ts.StringLiteralLike,
  containingFile: string,
  containingSourceFile: ts.SourceFile,
  options: ts.CompilerOptions,
  host: ts.ModuleResolutionHost,
  redirectedReference: ts.ResolvedProjectReference | undefined,
  system: ProgramSystem,
  cache?: ts.ModuleResolutionCache,
): ts.ResolvedModuleWithFailedLookupLocations => {
  const resolved = isJavaScriptFile(containingFile)
    ? undefined
    : ts.resolveModuleName(literal.text, containingFile, options, host, cache, redirectedReference);
  const resolvedExtension = resolved?.resolvedModule?.extension;
  if (resolvedExtension === ts.Extension.Json) return { resolvedModule: undefined };
  if (
    resolved !== undefined &&
    ((resolvedExtension !== undefined && !JAVASCRIPT_EXTENSIONS.has(resolvedExtension)) ||
      containingSourceFile.isDeclarationFile ||
      isTypeImport(literal))
  ) {
    return resolved;
  }
  const found = resolveModule(literal, containingFile, system);
  const extension = found === undefined ? undefined : getExtension(found);
  if (found === undefined || extension === undefined || extension === ts.Extension.Json) {
    return resolved ?? { resolvedModule: undefined };
  }
  return { resolvedModule: { resolvedFileName: found, extension, isExternalLibraryImport: false } };
};

const parseProject = (configPath: string, targetFile: string, system: ProgramSystem) => {
  const project = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...system,
      readDirectory: system.isHost
        ? createSingleFileReadDirectory(targetFile, system)
        : system.readDirectory,
      onUnRecoverableConfigFileDiagnostic: (error) => {
        throw new TlaTypeScriptError(
          ts.flattenDiagnosticMessageText(error.messageText, "\n"),
          error.file,
          error.start,
        );
      },
    },
  );
  if (project === undefined) return undefined;
  const parsed = { project, fileNames: new Set(project.fileNames) };
  system.projects.set(system.isHost ? `${configPath}\0${targetFile}` : configPath, parsed);
  return parsed;
};

export const getProject = (path: string, system: ProgramSystem) => {
  if (!system.fileExists(path)) return undefined;
  const file = system.resolvePath(path).replaceAll("\\", "/");
  const configPath = ts.findConfigFile(file.slice(0, file.lastIndexOf("/")), system.fileExists);
  const key =
    configPath === undefined ? undefined : system.isHost ? `${configPath}\0${file}` : configPath;
  const parsed =
    configPath === undefined || key === undefined
      ? undefined
      : (system.projects.get(key) ?? parseProject(configPath, file, system));
  if (parsed === undefined || !parsed.fileNames.has(file)) return undefined;
  const project = parsed.project;
  const error = ts.getConfigFileParsingDiagnostics(project)[0];
  if (error !== undefined) {
    throw new TlaTypeScriptError(
      ts.flattenDiagnosticMessageText(error.messageText, "\n"),
      error.file,
      error.start,
    );
  }
  return project;
};

export const getProjectOptions = (options: ts.CompilerOptions): ts.CompilerOptions => ({
  ...options,
  strict: true,
  strictNullChecks: true,
  noImplicitAny: true,
  allowJs: true,
  checkJs: true,
  moduleDetection: ts.ModuleDetectionKind.Force,
  noEmit: true,
  composite: false,
  incremental: false,
  declaration: false,
  declarationMap: false,
  emitDeclarationOnly: false,
  isolatedDeclarations: false,
  // An option that TypeScript deprecates still works as it did, and Node reads none of them.
  ignoreDeprecations: "6.0",
});

export const getTypedFile = (
  literal: ts.StringLiteralLike,
  entry: string,
  system: ProgramSystem,
): string | undefined => {
  if (isTypeImport(literal)) return undefined;
  const project = getProject(entry, system);
  const module = resolveLiteral(
    literal,
    literal.getSourceFile().fileName,
    literal.getSourceFile(),
    project === undefined ? COMPILER_OPTIONS : getProjectOptions(project.options),
    system,
    undefined,
    system,
  ).resolvedModule;
  return module === undefined || DECLARATION_EXTENSIONS.has(module.extension)
    ? undefined
    : module.resolvedFileName;
};

const emit = (path: string, text: string, options: ts.CompilerOptions, system: ProgramSystem) => {
  const isNodeModule =
    options.module !== undefined &&
    options.module >= ts.ModuleKind.Node16 &&
    options.module <= ts.ModuleKind.NodeNext;
  // HACK: transpileModule reads no package.json, so it writes a Node16 ES module as CommonJS.
  const isModule =
    isNodeModule &&
    ts.getImpliedNodeFormatForFile(system.resolvePath(path), undefined, system, options) ===
      ts.ModuleKind.ESNext;
  const emitted = ts.transpileModule(text, {
    fileName: path,
    compilerOptions: {
      ...options,
      noEmit: false,
      outDir: undefined,
      rootDir: undefined,
      outFile: undefined,
      declaration: false,
      emitDeclarationOnly: false,
      isolatedDeclarations: false,
      ignoreDeprecations: "6.0",
      ...(isModule
        ? { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }
        : {}),
    },
    reportDiagnostics: true,
  });
  const error = emitted.diagnostics?.at(0);
  if (error !== undefined) {
    throw new TlaTypeScriptError(
      ts.flattenDiagnosticMessageText(error.messageText, "\n"),
      error.file,
      error.start,
    );
  }
  return emitted.outputText;
};

const NON_ERASABLE_TEXT =
  /\b(?:enum|namespace|module|public|private|protected|readonly|override)\b|(?:^|[!%&(*+,:;=>?[{|}-]|\b(?:return|yield|await|typeof|void|throw|case|in|of))\s*<(?![<=])/m;

const hasClassField = (node: ts.Node): boolean =>
  isPropertyDeclaration(node) || (forEachChild(node, hasClassField) ?? false);

const getModuleNodes = (statement: ts.Statement): ts.Node[] => {
  const clause = isImportDeclaration(statement) ? statement.importClause : undefined;
  const bindings = clause?.namedBindings;
  const exported = isExportDeclaration(statement) ? statement.exportClause : undefined;
  return [
    statement,
    ...(clause?.name === undefined ? [] : [clause.name]),
    ...(bindings === undefined ? [] : isNamespaceImport(bindings) ? [bindings] : bindings.elements),
    ...(exported !== undefined && isNamedExports(exported) ? exported.elements : []),
  ];
};

const isStrippedModuleStatement = (statement: ts.Statement) =>
  (isImportDeclaration(statement) && statement.importClause?.isTypeOnly !== true) ||
  (isExportDeclaration(statement) && !statement.isTypeOnly) ||
  isExportAssignment(statement);

const isTypeOnlySpecifier = (node: ts.Node) =>
  (isImportSpecifier(node) || isExportSpecifier(node)) && node.isTypeOnly;

const hasCrossFileExport = (sourceFile: ts.SourceFile) => {
  const statements = sourceFile.statements.filter(isStrippedModuleStatement);
  if (statements.length === 0) return false;
  const imported = new Set(
    statements
      .filter(isImportDeclaration)
      .flatMap(getModuleNodes)
      .flatMap((node) =>
        isIdentifier(node)
          ? [node.text]
          : isNamespaceImport(node) || (isImportSpecifier(node) && !node.isTypeOnly)
            ? [node.name.text]
            : [],
      ),
  );
  return statements.some((statement) => {
    const isReexport = isExportDeclaration(statement) && statement.moduleSpecifier !== undefined;
    const clause = isExportDeclaration(statement) ? statement.exportClause : undefined;
    return (
      (isReexport && (clause === undefined || isNamespaceExport(clause))) ||
      (isExportAssignment(statement) &&
        isIdentifier(statement.expression) &&
        imported.has(statement.expression.text)) ||
      getModuleNodes(statement).some(
        (node) =>
          isExportSpecifier(node) &&
          !node.isTypeOnly &&
          (isReexport || imported.has((node.propertyName ?? node.name).text)),
      )
    );
  });
};

const emitInProject = (path: string, options: ts.CompilerOptions, system: ProgramSystem) => {
  if (!system.isHost) {
    throw new TlaTypeScriptError(
      `tla-ts can't tell which exports of ${path} tsc keeps without the host's files, as its project sets neither isolatedModules nor verbatimModuleSyntax`,
    );
  }
  const program = ts.createProgram({
    rootNames: [path],
    options: {
      ...options,
      noEmit: false,
      noEmitOnError: false,
      outDir: undefined,
      outFile: undefined,
      rootDir: undefined,
      declaration: false,
      declarationMap: false,
      emitDeclarationOnly: false,
      sourceMap: false,
      inlineSourceMap: false,
      composite: false,
      incremental: false,
    },
  });
  const written: string[] = [];
  program.emit(program.getSourceFile(path), (name, text) => {
    if (/\.[cm]?js$/.test(name)) written.push(text);
  });
  const output = written.at(0);
  if (output === undefined)
    throw new TlaTypeScriptError(`tla-ts can't run ${path}, of which tsc emits nothing`);
  return output;
};

const getKey = (node: ts.Node) => `${node.kind}@${node.pos}`;

const isElided = (sourceFile: ts.SourceFile, path: string, text: string) => {
  const candidates = sourceFile.statements.filter(
    (statement) =>
      isStrippedModuleStatement(statement) &&
      !(
        isExportDeclaration(statement) &&
        statement.moduleSpecifier === undefined &&
        statement.exportClause !== undefined &&
        isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.length === 0
      ),
  );
  if (candidates.length === 0) return false;
  const kept = new Set<string>();
  ts.transpileModule(text, {
    fileName: path,
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve },
    transformers: {
      after: [
        () => (file) => {
          for (const node of file.statements.flatMap(getModuleNodes)) {
            kept.add(getKey(ts.getOriginalNode(node)));
          }
          return file;
        },
      ],
    },
  });
  return candidates
    .flatMap(getModuleNodes)
    .some((node) => !isTypeOnlySpecifier(node) && !kept.has(getKey(node)));
};

const compileTypeScript = (path: string, text: string, system: ProgramSystem) => {
  const options = getProject(path, system)?.options;
  if (options === undefined) return text;
  const isElidable =
    options.verbatimModuleSyntax !== true &&
    /\b(?:import|export)\b/.test(text) &&
    ts.getImpliedNodeFormatForFile(system.resolvePath(path), undefined, system, {
      module: ts.ModuleKind.NodeNext,
    }) !== ts.ModuleKind.CommonJS;
  let parsed: ts.SourceFile | undefined;
  const getParsed = () => (parsed ??= parseFile(path, text));
  const isDefiningFields =
    options.useDefineForClassFields ??
    (options.target ?? ts.ScriptTarget.LatestStandard) >= ts.ScriptTarget.ES2022;
  const hasAssignedField =
    !isDefiningFields && /\bclass\b/.test(text) && hasClassField(getParsed());
  if (!isElidable && !hasAssignedField && options.erasableSyntaxOnly === true) return text;
  const isStrippable = !NON_ERASABLE_TEXT.test(text) || !hasNonErasableSyntax(getParsed());
  // tsc rejects such syntax in a project that allows only erasable syntax, and Node's stripping rejects it too.
  if (!isStrippable && options.erasableSyntaxOnly === true) return text;
  if (isStrippable && !isElidable && !hasAssignedField) return text;
  if (
    options.isolatedModules !== true &&
    options.verbatimModuleSyntax !== true &&
    hasCrossFileExport(getParsed())
  ) {
    return emitInProject(path, options, system);
  }
  return isStrippable && !hasAssignedField && !isElided(getParsed(), path, text)
    ? text
    : emit(
        path,
        text,
        {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.Preserve,
          verbatimModuleSyntax: options.verbatimModuleSyntax,
          useDefineForClassFields: isDefiningFields,
          experimentalDecorators: options.experimentalDecorators,
        },
        system,
      );
};

export const getCompiledText = (path: string, text: string, system = getHostSystem()) => {
  if (/\.[jt]sx$/.test(path)) {
    const options = getProject(path, system)?.options ?? { jsx: ts.JsxEmit.ReactJSX };
    if (options.jsx === ts.JsxEmit.Preserve || options.jsx === ts.JsxEmit.ReactNative) {
      throw new TlaTypeScriptError(
        `tla-ts can't run ${path}, whose tsconfig.json leaves its JSX for another tool to compile`,
      );
    }
    return emit(path, text, options, system);
  }
  return /\.[cm]?ts$/.test(path) && !/\.d\.(?:[^/]*\.)?[cm]?ts$/.test(path)
    ? compileTypeScript(path, text, system)
    : text;
};

let runFiles: Map<string, ts.SourceFile> | undefined;

let runProjects: Map<string, RunProject> | undefined;

interface ReusableProgram {
  readonly optionsKey: string;
  readonly library: Library;
  readonly isHost: boolean;
  readonly program: ts.Program;
}

let lastReusableProgram: ReusableProgram | undefined;
const sourceFileJsDocModes = new WeakMap<ts.SourceFile, ts.JSDocParsingMode>();

interface RunProject {
  program: ts.Program;
}

export const shareParsedFiles = async <Result>(
  run: (releaseParsedFiles?: () => void) => Promise<Result>,
) => {
  if (runFiles !== undefined) return run();
  const files = new Map<string, ts.SourceFile>();
  const projects = new Map<string, RunProject>();
  runFiles = files;
  runProjects = projects;
  try {
    return await run(() => {
      projects.clear();
      files.clear();
    });
  } finally {
    runFiles = undefined;
    runProjects = undefined;
  }
};

const isResolvedWithoutTypes = (program: ts.Program, rootFile: ts.SourceFile): boolean => {
  if (rootFile.typeReferenceDirectives.length > 0) return false;
  const checker = program.getTypeChecker();
  let isResolved = true;
  const visit = (node: ts.Node): void => {
    if (!isResolved) return;
    if (isMetaProperty(node)) {
      isResolved = false;
      return;
    }
    if (
      (isImportDeclaration(node) || isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      isStringLiteral(node.moduleSpecifier)
    ) {
      if (checker.getSymbolAtLocation(node.moduleSpecifier) === undefined) {
        isResolved = false;
        return;
      }
    } else if (isPropertyAccessExpression(node)) {
      if (checker.getSymbolAtLocation(node.name) === undefined) {
        isResolved = false;
        return;
      }
      visit(node.expression);
      return;
    } else if (isIdentifier(node)) {
      const parent = node.parent;
      const isSkipped =
        (isPropertyAssignment(parent) && parent.name === node) ||
        (isPropertySignature(parent) && parent.name === node) ||
        (isPropertyDeclaration(parent) && parent.name === node) ||
        (isMethodDeclaration(parent) && parent.name === node) ||
        (isMethodSignature(parent) && parent.name === node) ||
        (isGetAccessorDeclaration(parent) && parent.name === node) ||
        (isSetAccessorDeclaration(parent) && parent.name === node) ||
        (isLabeledStatement(parent) && parent.label === node) ||
        (isBreakOrContinueStatement(parent) && parent.label === node) ||
        (isJsxAttribute(parent) && parent.name === node) ||
        (isJsxOpeningElement(parent) && parent.tagName === node) ||
        (isJsxClosingElement(parent) && parent.tagName === node) ||
        (isJsxSelfClosingElement(parent) && parent.tagName === node);
      if (!isSkipped && checker.getSymbolAtLocation(node) === undefined) {
        isResolved = false;
        return;
      }
    }
    forEachChild(node, visit);
  };
  visit(rootFile);
  return isResolved;
};

const createRootsProgram = (
  roots: readonly string[],
  project: ts.ParsedCommandLine | undefined,
  library: Library,
  system: ProgramSystem,
  source?: { path: string; text: string },
) => {
  const libraries = library.texts;
  const options = project === undefined ? COMPILER_OPTIONS : getProjectOptions(project.options);
  if (
    libraries === undefined &&
    project !== undefined &&
    roots.length === 1 &&
    project.projectReferences === undefined
  ) {
    const root = roots[0];
    const rootText = root === source?.path ? source.text : system.readFile(root);
    if (rootText !== undefined) {
      const fast = tryCreateFastProgram(root, rootText, options, system);
      if (fast !== undefined) return fast;
    }
  }
  if (libraries === undefined && ts.sys === undefined) {
    throw new TlaTypeScriptError(
      "tla-ts can't read TypeScript's declaration files without a file system, so a host without one passes their texts",
    );
  }
  if (libraries !== undefined) checkLibraries(options, libraries);
  const libraryHost =
    libraries === undefined ? ts.createCompilerHost(options) : createLibraryHost(libraries);
  const isLibraryFile = (fileName: string) =>
    libraries === undefined
      ? fileName.startsWith(`${libraryHost.getDefaultLibLocation?.()}/`)
      : libraries.has(fileName);
  const host: ts.CompilerHost = system.isHost
    ? libraryHost
    : {
        ...libraryHost,
        getSourceFile: (fileName, languageVersion) => {
          if (isLibraryFile(fileName)) return libraryHost.getSourceFile(fileName, languageVersion);
          const text = system.readFile(fileName);
          return text === undefined
            ? undefined
            : ts.createSourceFile(fileName, text, languageVersion);
        },
        fileExists: (fileName) =>
          isLibraryFile(fileName) ? libraryHost.fileExists(fileName) : system.fileExists(fileName),
        readFile: (fileName) =>
          isLibraryFile(fileName) ? libraryHost.readFile(fileName) : system.readFile(fileName),
        directoryExists: system.directoryExists,
        getDirectories: system.getDirectories,
        realpath: system.realpath,
        getCurrentDirectory: system.getCurrentDirectory,
      };
  const optionsKey = JSON.stringify(options);
  const reusedOldProgram =
    !system.isHost &&
    project?.projectReferences === undefined &&
    lastReusableProgram !== undefined &&
    lastReusableProgram.optionsKey === optionsKey &&
    lastReusableProgram.library === library &&
    lastReusableProgram.isHost === system.isHost
      ? lastReusableProgram.program
      : undefined;
  const rootNames = new Map(roots.map((root) => [system.resolvePath(root), root]));
  const getExpectedJsDocMode = (languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions) =>
    typeof languageVersion === "object"
      ? (languageVersion.jsDocParsingMode ?? ts.JSDocParsingMode.ParseForTypeInfo)
      : ts.JSDocParsingMode.ParseForTypeInfo;
  const tryReuseOldFile = (
    fileName: string,
    text: string,
    languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  ) => {
    if (reusedOldProgram === undefined || isJavaScriptFile(fileName)) return undefined;
    const oldFile = reusedOldProgram.getSourceFile(fileName);
    if (oldFile === undefined || oldFile.text !== text) return undefined;
    const targetVersion =
      typeof languageVersion === "object" ? languageVersion.languageVersion : languageVersion;
    const expectedJsDocMode = getExpectedJsDocMode(languageVersion);
    if (
      oldFile.languageVersion !== targetVersion ||
      sourceFileJsDocModes.get(oldFile) !== expectedJsDocMode
    ) {
      return undefined;
    }
    return oldFile;
  };
  const rememberJsDocMode = (
    file: ts.SourceFile | undefined,
    languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  ) => {
    if (file !== undefined) sourceFileJsDocModes.set(file, getExpectedJsDocMode(languageVersion));
    return file;
  };
  const getSourceFile = (
    fileName: string,
    languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  ) => {
    if (fileName === JSON_DECLARATIONS.path) {
      const reused = tryReuseOldFile(fileName, JSON_DECLARATIONS.text, languageVersion);
      return (
        reused ??
        rememberJsDocMode(
          ts.createSourceFile(fileName, JSON_DECLARATIONS.text, languageVersion),
          languageVersion,
        )
      );
    }
    if (fileName === source?.path) {
      const reused = tryReuseOldFile(fileName, source.text, languageVersion);
      return (
        reused ??
        rememberJsDocMode(
          createFile(fileName, source.text, languageVersion, system),
          languageVersion,
        )
      );
    }
    const declared = library.files.get(fileName);
    if (declared !== undefined) return declared;
    if (isLibraryFile(fileName)) {
      const file = libraryHost.getSourceFile(fileName, LIBRARY_PARSE_OPTIONS);
      if (file !== undefined) library.files.set(fileName, file);
      return file;
    }
    if (/\.d\.(?:[^/]*\.)?[cm]?ts$/.test(fileName)) {
      const text = host.readFile(fileName);
      if (text !== undefined) {
        const reused = tryReuseOldFile(fileName, text, LIBRARY_PARSE_OPTIONS);
        if (reused !== undefined) return reused;
      }
      return rememberJsDocMode(
        host.getSourceFile(fileName, LIBRARY_PARSE_OPTIONS),
        LIBRARY_PARSE_OPTIONS,
      );
    }
    const text = host.readFile(fileName);
    if (text === undefined) return undefined;
    const reused = tryReuseOldFile(fileName, text, languageVersion);
    return (
      reused ??
      rememberJsDocMode(createFile(fileName, text, languageVersion, system), languageVersion)
    );
  };
  const resolutionCache = ts.createModuleResolutionCache(
    system.getCurrentDirectory(),
    (fileName) => fileName,
    options,
  );
  const programHost: ts.CompilerHost & SourceRedirectingHost = {
    ...host,
    jsDocParsingMode: ts.JSDocParsingMode.ParseForTypeInfo,
    useSourceOfProjectReferenceRedirect: () => true,
    getSourceFile: (fileName, given) => {
      const languageVersion = roots.includes(fileName)
        ? {
            ...(typeof given === "object" ? given : { languageVersion: given }),
            jsDocParsingMode: ts.JSDocParsingMode.ParseAll,
          }
        : given;
      const key = `${optionsKey}\n${JSON.stringify(languageVersion)}\n${fileName}`;
      const shared = runFiles?.get(key);
      if (shared !== undefined && (fileName !== source?.path || shared.text === source.text)) {
        return shared;
      }
      const file = getSourceFile(fileName, languageVersion);
      if (file !== undefined) runFiles?.set(key, file);
      return file;
    },
    fileExists: (fileName) => fileName === source?.path || host.fileExists(fileName),
    readFile: (fileName) => (fileName === source?.path ? source.text : host.readFile(fileName)),
    resolveModuleNameLiterals:
      libraries === undefined || !system.isHost
        ? (
            literals,
            containingFile,
            redirectedReference,
            resolutionOptions,
            containingSourceFile,
          ) => {
            return literals.map((literal) => {
              const found = resolveLiteral(
                literal,
                containingFile,
                containingSourceFile,
                resolutionOptions,
                host,
                redirectedReference,
                system,
                resolutionCache,
              );
              const module = found.resolvedModule;
              const root =
                module === undefined
                  ? undefined
                  : rootNames.get(system.resolvePath(module.resolvedFileName));
              return root === undefined || module === undefined
                ? found
                : { ...found, resolvedModule: { ...module, resolvedFileName: root } };
            });
          }
        : undefined,
  };
  const programOptions: ts.CompilerOptions = {
    ...options,
    jsx: ts.JsxEmit.Preserve,
    jsxImportSource: undefined,
  };
  let oldProgram: ts.Program | undefined = reusedOldProgram;
  if (
    libraries === undefined &&
    roots.length === 1 &&
    (options.types === undefined || options.types.length > 0)
  ) {
    const withoutTypes = ts.createProgram({
      rootNames: [...roots, JSON_DECLARATIONS.path],
      options: { ...programOptions, types: [] },
      projectReferences: project?.projectReferences,
      host: programHost,
      oldProgram,
    });
    const rootFile = withoutTypes.getSourceFile(roots[0]);
    if (
      rootFile !== undefined &&
      (isResolvedWithoutTypes(withoutTypes, rootFile) ||
        withoutTypes.getSemanticDiagnostics(rootFile).length === 0)
    ) {
      if (!system.isHost && project?.projectReferences === undefined) {
        lastReusableProgram = { optionsKey, library, isHost: system.isHost, program: withoutTypes };
      }
      return withoutTypes;
    }
    oldProgram = withoutTypes;
  }
  const created = ts.createProgram({
    rootNames: [...roots, JSON_DECLARATIONS.path],
    options: programOptions,
    projectReferences: project?.projectReferences,
    host: programHost,
    oldProgram,
  });
  if (!system.isHost && project?.projectReferences === undefined) {
    lastReusableProgram = { optionsKey, library, isHost: system.isHost, program: created };
  }
  return created;
};

export const getRunProgram = (fileName: string) => {
  if (runProjects === undefined) return undefined;
  const path = fileName.replaceAll("\\", "/");
  const run = runProjects.get(path);
  if (run !== undefined) return run.program;
  const system = getHostSystem();
  const program = createRootsProgram([path], getProject(path, system), getDefaultLibrary(), system);
  runProjects.clear();
  runProjects.set(path, { program });
  return program;
};

export const getRunSourceFile = (path: string, text: string) =>
  [...(runProjects?.values() ?? [])]
    .flatMap((project) => {
      const file = project.program.getSourceFile(path);
      return file?.fileName === path && file.text === text
        ? [{ file, errors: project.program.getSyntacticDiagnostics(file) }]
        : [];
    })
    .at(0);

export const parseFile = (path: string, text: string) =>
  getRunSourceFile(path, text)?.file ??
  ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);

export const createProgram = (
  source: string,
  path: string,
  library: Library = getDefaultLibrary(),
  system = getHostSystem(),
) => {
  const run = library === defaultLibrary && system.isHost ? getRunProgram(path) : undefined;
  const runFile = run?.getSourceFile(path);
  const program =
    run !== undefined && runFile?.fileName === path && runFile.text === source
      ? run
      : createRootsProgram(
          [path],
          library.texts === undefined || !system.isHost ? getProject(path, system) : undefined,
          library,
          system,
          { path, text: source },
        );
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(path);
  if (sourceFile === undefined) throw new TlaTypeScriptError(`Can't read ${path}`);
  return {
    program,
    sourceFile,
    checker,
    options: program.getCompilerOptions(),
  };
};

export const createCallerProgram = (
  source: string,
  path: string,
  callers: readonly string[],
  library: Library = getDefaultLibrary(),
  system = getHostSystem(),
) =>
  createRootsProgram(
    [path, ...callers],
    library.texts === undefined || !system.isHost ? getProject(path, system) : undefined,
    library,
    system,
    { path, text: source },
  );
