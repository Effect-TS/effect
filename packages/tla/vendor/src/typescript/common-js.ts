import ts from "@typescript/typescript6";
import { isImportOrExport } from "./context";
import type { ProgramSystem } from "./system";

const SK = ts.SyntaxKind;
const forEachChild = ts.forEachChild;

// The modules that Node builds in, which a specifier names before any package does.
const NODE_MODULES = new Set([
  "_http_agent",
  "_http_client",
  "_http_common",
  "_http_incoming",
  "_http_outgoing",
  "_http_server",
  "_tls_common",
  "_tls_wrap",
  "assert",
  "assert/strict",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "dns/promises",
  "domain",
  "events",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "inspector",
  "inspector/promises",
  "module",
  "net",
  "os",
  "path",
  "path/posix",
  "path/win32",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "readline/promises",
  "repl",
  "stream",
  "stream/consumers",
  "stream/promises",
  "stream/web",
  "string_decoder",
  "sys",
  "timers",
  "timers/promises",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "util/types",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

// The conditions that Node matches in a package's exports, for an import and for a require.
const IMPORT_CONDITIONS = new Set(["node", "import", "module-sync", "default"]);
const REQUIRE_CONDITIONS = new Set(["node", "require", "module-sync", "default"]);

const getDirectory = (system: ProgramSystem, path: string) => {
  const absolute = system.resolvePath(path).replaceAll("\\", "/");
  return absolute.slice(0, Math.max(absolute.lastIndexOf("/"), 1));
};

export const joinPath = (directory: string, relative: string) => {
  const segments: string[] = [];
  for (const segment of `${relative.startsWith("/") ? "" : directory}/${relative}`.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== "" && segment !== ".") segments.push(segment);
  }
  return `/${segments.join("/")}`;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const readPackage = (
  system: ProgramSystem,
  directory: string,
): Record<string, unknown> | undefined => {
  const text = system.readFile(`${directory}/package.json`);
  const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
  return isObject(parsed) ? parsed : undefined;
};

const resolveTarget = (
  directory: string,
  target: unknown,
  match: string | undefined,
  conditions: ReadonlySet<string>,
): string | undefined => {
  if (typeof target === "string") {
    if (!target.startsWith("./")) return undefined;
    return joinPath(directory, match === undefined ? target : target.replaceAll("*", match));
  }
  if (Array.isArray(target)) {
    return target.reduce<string | undefined>(
      (found, inner) => found ?? resolveTarget(directory, inner, match, conditions),
      undefined,
    );
  }
  if (!isObject(target)) return undefined;
  return Object.entries(target).reduce<string | undefined>(
    (found, entry) =>
      found ??
      (conditions.has(entry[0])
        ? resolveTarget(directory, entry[1], match, conditions)
        : undefined),
    undefined,
  );
};

// PATTERN_KEY_COMPARE of Node's resolver, which puts the most specific pattern first.
const comparePatterns = (left: string, right: string) => {
  const leftBase = left.indexOf("*") + 1 || left.length;
  const rightBase = right.indexOf("*") + 1 || right.length;
  return rightBase - leftBase || right.length - left.length;
};

// PACKAGE_EXPORTS_RESOLVE of Node's resolver, for a subpath that starts with a dot.
const resolveExports = (
  directory: string,
  subpath: string,
  exports: unknown,
  conditions: ReadonlySet<string>,
) => {
  const isSugar =
    typeof exports === "string" ||
    Array.isArray(exports) ||
    (isObject(exports) && Object.keys(exports).every((key) => !key.startsWith(".")));
  const map = isSugar ? { ".": exports } : exports;
  if (!isObject(map)) return undefined;
  if (Object.hasOwn(map, subpath) && !subpath.includes("*")) {
    return resolveTarget(directory, map[subpath], undefined, conditions);
  }
  const pattern = Object.keys(map)
    .filter((key) => {
      const star = key.indexOf("*");
      return (
        star !== -1 &&
        key.indexOf("*", star + 1) === -1 &&
        subpath.startsWith(key.slice(0, star)) &&
        subpath !== key.slice(0, star) &&
        subpath.length >= key.length &&
        subpath.endsWith(key.slice(star + 1))
      );
    })
    .reduce<string | undefined>(
      (best, key) => (best === undefined || comparePatterns(key, best) < 0 ? key : best),
      undefined,
    );
  if (pattern === undefined) return undefined;
  const star = pattern.indexOf("*");
  return resolveTarget(
    directory,
    map[pattern],
    subpath.slice(star, subpath.length - (pattern.length - star - 1)),
    conditions,
  );
};

const getPackageName = (specifier: string) => {
  const segments = specifier.split("/");
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
};

const getNodeModuleDirectories = (system: ProgramSystem, directory: string): string[] =>
  directory === "/"
    ? ["/node_modules"]
    : [
        ...(directory.endsWith("/node_modules") ? [] : [`${directory}/node_modules`]),
        ...getNodeModuleDirectories(system, getDirectory(system, directory)),
      ];

const resolvePackage = (
  system: ProgramSystem,
  specifier: string,
  directories: readonly string[],
  conditions: ReadonlySet<string>,
  load: (path: string) => string | undefined,
): string | undefined => {
  const modules = directories.at(0);
  if (modules === undefined) return undefined;
  const name = getPackageName(specifier);
  const exports = readPackage(system, `${modules}/${name}`)?.exports;
  if (exports === undefined) {
    return (
      load(`${modules}/${specifier}`) ??
      resolvePackage(system, specifier, directories.slice(1), conditions, load)
    );
  }
  const target = resolveExports(
    `${modules}/${name}`,
    `.${specifier.slice(name.length)}`,
    exports,
    conditions,
  );
  return target !== undefined && system.fileExists(target) ? target : undefined;
};

// LOAD_AS_FILE and LOAD_AS_DIRECTORY of Node's require.
const loadAsFile = (system: ProgramSystem, path: string) =>
  [path, `${path}.js`, `${path}.json`, `${path}.node`].find(system.fileExists);

const loadIndex = (system: ProgramSystem, path: string) =>
  [`${path}/index.js`, `${path}/index.json`, `${path}/index.node`].find(system.fileExists);

const loadAsDirectory = (system: ProgramSystem, path: string) => {
  const main = readPackage(system, path)?.main;
  const mainPath = typeof main === "string" ? joinPath(path, main) : undefined;
  return (
    (mainPath === undefined
      ? undefined
      : (loadAsFile(system, mainPath) ?? loadIndex(system, mainPath))) ?? loadIndex(system, path)
  );
};

const loadRequired = (system: ProgramSystem, path: string) =>
  (path.endsWith("/") ? undefined : loadAsFile(system, path)) ?? loadAsDirectory(system, path);

const isRelative = (specifier: string) =>
  specifier.startsWith("./") ||
  specifier.startsWith("../") ||
  specifier.startsWith("/") ||
  specifier === "." ||
  specifier === "..";

// A specifier of a module that Node builds in.
export const isNodeModule = (specifier: string) =>
  specifier.startsWith("node:") || NODE_MODULES.has(specifier);

const resolveRequire = (system: ProgramSystem, specifier: string, fileName: string) => {
  if (isNodeModule(specifier) || specifier.startsWith("#")) return undefined;
  const directory = getDirectory(system, fileName);
  const found = isRelative(specifier)
    ? loadRequired(system, joinPath(directory, specifier))
    : resolvePackage(
        system,
        specifier,
        getNodeModuleDirectories(system, directory),
        REQUIRE_CONDITIONS,
        (path) => loadRequired(system, path),
      );
  return found === undefined ? undefined : system.realpath(found);
};

const isBindingName = (node: ts.Identifier) => {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassLike(parent) ||
      (ts.isBindingElement(parent) && parent.propertyName !== node)) &&
    parent.name === node
  );
};

export const isProcessExit = (node: ts.Node) => {
  const call = ts.isExpressionStatement(node) ? node.expression : node;
  return (
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    ts.isIdentifier(call.expression.expression) &&
    call.expression.expression.text === "process" &&
    call.expression.name.text === "exit" &&
    (call.arguments.length === 0 ||
      (call.arguments.length === 1 &&
        ts.isNumericLiteral(call.arguments[0]) &&
        call.arguments[0].text === "0"))
  );
};

const PROCESS_NOT_MEMBER = /\bprocess\b(?!\s*\.)/g;

// Whether a file declares process, which process.env then doesn't read Node's.
export const isProcessDeclared = (file: ts.SourceFile) => {
  const text = file.text;
  PROCESS_NOT_MEMBER.lastIndex = 0;
  let match = PROCESS_NOT_MEMBER.exec(text);
  if (match === null) return false;
  const positions: number[] = [];
  while (match !== null) {
    positions.push(match.index);
    match = PROCESS_NOT_MEMBER.exec(text);
  }
  const count = positions.length;
  const firstPos = positions[0];
  const lastPos = positions[count - 1];
  const visit = (node: ts.Node): boolean => {
    const pos = node.pos;
    const end = node.end;
    if (end <= firstPos || pos > lastPos) return false;
    if (count > 1) {
      let low = 0;
      let high = count - 1;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (positions[mid] < pos) low = mid + 1;
        else high = mid;
      }
      if (positions[low] >= end) return false;
    }
    if (node.kind === SK.Identifier) {
      const ident = node as ts.Identifier;
      return ident.text === "process" && isBindingName(ident);
    }
    if (node.kind <= SK.LastToken) return false;
    return forEachChild(node, visit) ?? false;
  };
  return visit(file);
};

const getConstant = (
  node: ts.Expression,
  isInnerProcessDeclared: boolean,
  system: ProgramSystem,
  envReads?: Map<string, string | undefined>,
): { value: unknown } | undefined => {
  if (ts.isParenthesizedExpression(node)) {
    return getConstant(node.expression, isInnerProcessDeclared, system, envReads);
  }
  if (ts.isStringLiteralLike(node)) return { value: node.text };
  if (node.kind === SK.TrueKeyword) return { value: true };
  if (node.kind === SK.FalseKeyword) return { value: false };
  if (node.kind === SK.NullKeyword) return { value: null };
  if (
    !isInnerProcessDeclared &&
    ts.isPropertyAccessExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "env" &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "process"
  ) {
    const envName = node.name.text;
    const value = system.getEnvironmentVariable(envName);
    envReads?.set(envName, value);
    return { value };
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === SK.ExclamationToken) {
    const operand = getConstant(node.operand, isInnerProcessDeclared, system, envReads);
    return operand === undefined ? undefined : { value: !operand.value };
  }
  if (!ts.isBinaryExpression(node)) return undefined;
  const left = getConstant(node.left, isInnerProcessDeclared, system, envReads);
  const right = getConstant(node.right, isInnerProcessDeclared, system, envReads);
  if (left === undefined || right === undefined) return undefined;
  const kind = node.operatorToken.kind;
  return kind === SK.EqualsEqualsEqualsToken
    ? { value: left.value === right.value }
    : kind === SK.ExclamationEqualsEqualsToken
      ? { value: left.value !== right.value }
      : kind === SK.AmpersandAmpersandToken
        ? { value: left.value && right.value }
        : kind === SK.BarBarToken
          ? { value: left.value || right.value }
          : undefined;
};

export const isDeadCode = (
  node: ts.Node,
  isInnerProcessDeclared: boolean,
  system: ProgramSystem,
  envReads?: Map<string, string | undefined>,
): boolean => {
  const parent = node.parent;
  if (parent === undefined) return false;
  const getTruth = (condition: ts.Expression) => {
    const constant = getConstant(condition, isInnerProcessDeclared, system, envReads);
    return constant === undefined ? undefined : Boolean(constant.value);
  };
  const isSkipped =
    ts.isIfStatement(parent) && node !== parent.expression
      ? getTruth(parent.expression) === (node === parent.elseStatement)
      : ts.isConditionalExpression(parent) && node !== parent.condition
        ? getTruth(parent.condition) === (node === parent.whenFalse)
        : ts.isBinaryExpression(parent) &&
          node === parent.right &&
          ((parent.operatorToken.kind === SK.AmpersandAmpersandToken &&
            getTruth(parent.left) === false) ||
            (parent.operatorToken.kind === SK.BarBarToken && getTruth(parent.left) === true));
  return isSkipped || isDeadCode(parent, isInnerProcessDeclared, system, envReads);
};

export const resolveImport = (system: ProgramSystem, specifier: string, fileName: string) => {
  if (isNodeModule(specifier) || specifier.startsWith("#")) return undefined;
  const directory = getDirectory(system, fileName);
  const loadExact = (path: string) => (system.fileExists(path) ? path : undefined);
  const loadMain = (path: string) =>
    specifier === getPackageName(specifier) ? loadAsDirectory(system, path) : loadExact(path);
  const found = isRelative(specifier)
    ? loadExact(joinPath(directory, specifier))
    : resolvePackage(
        system,
        specifier,
        getNodeModuleDirectories(system, directory),
        IMPORT_CONDITIONS,
        loadMain,
      );
  return found === undefined ? undefined : system.realpath(found);
};

// A call of the require that Node passes a CommonJS module, with a string.
const isRequireCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "require" &&
  node.arguments.length === 1 &&
  ts.isStringLiteralLike(node.arguments[0]);

export const resolveModule = (
  specifier: ts.StringLiteralLike,
  fileName: string,
  system: ProgramSystem,
) => {
  const call = specifier.parent;
  if (isRequireCall(call)) {
    return isDeadCode(call, isProcessDeclared(specifier.getSourceFile()), system)
      ? undefined
      : resolveRequire(system, specifier.text, fileName);
  }
  return resolveImport(system, specifier.text, fileName);
};

const getPackageType = (system: ProgramSystem, directory: string): unknown => {
  const found = readPackage(system, directory);
  return found !== undefined || directory === "/"
    ? found?.type
    : getPackageType(system, getDirectory(system, directory));
};

export const findPackageDirectory = (system: ProgramSystem, path: string): string | undefined => {
  const directory = getDirectory(system, path);
  return system.fileExists(`${directory}/package.json`)
    ? directory
    : directory === "/"
      ? undefined
      : findPackageDirectory(system, directory);
};

const hasModuleSyntax = (node: ts.Node): boolean =>
  isImportOrExport(node) ||
  (ts.isMetaProperty(node) && node.keywordToken === SK.ImportKeyword) ||
  ts.isAwaitExpression(node) ||
  (ts.isForOfStatement(node) && node.awaitModifier !== undefined) ||
  (!ts.isFunctionLike(node) && (forEachChild(node, hasModuleSyntax) ?? false));

export const createJavaScriptFile = (
  fileName: string,
  text: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
  system: ProgramSystem,
) => {
  const options = typeof languageVersion === "object" ? languageVersion : { languageVersion };
  const create = (impliedNodeFormat: ts.ResolutionMode) =>
    ts.createSourceFile(fileName, text, { ...options, impliedNodeFormat }, true);
  if (fileName.endsWith(".mjs")) return create(ts.ModuleKind.ESNext);
  if (fileName.endsWith(".cjs")) return create(ts.ModuleKind.CommonJS);
  const type = getPackageType(system, getDirectory(system, fileName));
  if (type === "module") return create(ts.ModuleKind.ESNext);
  const file = create(ts.ModuleKind.CommonJS);
  return type === undefined && hasModuleSyntax(file) ? create(ts.ModuleKind.ESNext) : file;
};
