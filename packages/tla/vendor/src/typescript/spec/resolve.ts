import ts from "@typescript/typescript6";
import { TlaTypeScriptError } from "../../errors";
import { containsModuleSyntax } from "../early-errors";
import { isNodeModule } from "../common-js";
import { getProject, getProjectOptions } from "../program";
import { getHostSystem, type ProgramSystem } from "../system";
import { stripTypes } from "./strip-types";

// The options that a program's modules resolve by where no project holds its entry: Node's.
const NODE_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
};

const BUNDLER_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

const RESOLVER_URL = "file:///tla-ts-resolve.mjs";
const RESOLVE_REQUEST = "tla-ts:resolve";

// The codes of the errors that Node's resolution throws where it finds no file for a specifier.
const RESOLUTION_ERRORS = new Set([
  "MODULE_NOT_FOUND",
  "ERR_MODULE_NOT_FOUND",
  "ERR_PACKAGE_PATH_NOT_EXPORTED",
  "ERR_PACKAGE_IMPORT_NOT_DEFINED",
  "ERR_UNSUPPORTED_DIR_IMPORT",
  "ERR_INVALID_MODULE_SPECIFIER",
  "ERR_INVALID_PACKAGE_CONFIG",
  "ERR_INVALID_PACKAGE_TARGET",
  "ERR_UNSUPPORTED_RESOLVE_REQUEST",
]);

const DETERMINED_ERRORS = new Set([
  "ERR_MODULE_NOT_FOUND",
  "ERR_UNSUPPORTED_DIR_IMPORT",
  "ERR_PACKAGE_PATH_NOT_EXPORTED",
  "ERR_INVALID_MODULE_SPECIFIER",
]);

export interface ResolutionFailure {
  name: string;
  code: string;
  message: string;
  url: string | undefined;
  stderr: string | undefined;
}

// Node's module, where Node runs this process, whose resolution the code that runs takes.
const getNodeModule = () =>
  globalThis.process?.versions?.bun === undefined
    ? globalThis.process?.getBuiltinModule?.("node:module")
    : undefined;

const resolveImport = (
  module: NonNullable<ReturnType<typeof getNodeModule>>,
  specifier: string,
  containingFile: string,
) => {
  const url = process.getBuiltinModule("node:url");
  const resolved: { url?: string; error?: unknown } = {};
  const hooks = module.registerHooks({
    resolve: (request, context, next) => {
      if (request === RESOLVER_URL)
        return { url: RESOLVER_URL, format: "module", shortCircuit: true };
      if (request !== RESOLVE_REQUEST) return next(request, context);
      try {
        resolved.url = next(specifier, {
          ...context,
          parentURL: url.pathToFileURL(containingFile).href,
        }).url;
      } catch (error) {
        resolved.error = error;
      }
      return { url: "data:,", shortCircuit: true };
    },
    load: (location, context, next) =>
      location === RESOLVER_URL
        ? {
            format: "module",
            source: `export const resolve = () => import.meta.resolve(${JSON.stringify(RESOLVE_REQUEST)});`,
            shortCircuit: true,
          }
        : next(location, context),
  });
  const require = module.createRequire(containingFile);
  try {
    require(RESOLVER_URL).resolve();
  } finally {
    hooks.deregister();
    delete require.cache[url.fileURLToPath(RESOLVER_URL)];
  }
  if (resolved.error !== undefined) throw resolved.error;
  return resolved.url;
};

const getFolded = (name: string) => name.normalize("NFC").toUpperCase().toLowerCase();

const isCaseDependent = (path: string): boolean => {
  const fs = process.getBuiltinModule("node:fs");
  const nodePath = process.getBuiltinModule("node:path");
  const parent = nodePath.dirname(path);
  if (parent === path || fs.existsSync(path)) return false;
  if (!fs.existsSync(parent)) return isCaseDependent(parent);
  const name = getFolded(nodePath.basename(path));
  return (
    fs.statSync(parent).isDirectory() &&
    fs.readdirSync(parent).some((entry) => getFolded(entry) === name)
  );
};

const isRequireCaseDependent = (path: string) => {
  const fs = process.getBuiltinModule("node:fs");
  const nodePath = process.getBuiltinModule("node:path");
  const parent = nodePath.dirname(path);
  const base = nodePath.basename(path);
  if (fs.existsSync(path)) return true;
  if (!fs.existsSync(parent)) return isCaseDependent(parent);
  return (
    fs.statSync(parent).isDirectory() &&
    fs
      .readdirSync(parent)
      .some(
        (entry) =>
          getFolded(entry).startsWith(getFolded(base)) &&
          !(
            entry.startsWith(base) &&
            entry.slice(base.length) === entry.slice(base.length).toLowerCase()
          ),
      )
  );
};

const isRequireNotFound = (error: Error, specifier: string, containingFile: string) =>
  Object.getPrototypeOf(error) === Error.prototype &&
  Reflect.ownKeys(error).map(String).join() === "stack,message,code,requireStack" &&
  error.message === `Cannot find module '${specifier}'\nRequire stack:\n- ${containingFile}` &&
  !(/^(?:\.\.?(?:\/|$)|\/)/.test(specifier)
    ? isRequireCaseDependent(
        process.getBuiltinModule("node:path").resolve(containingFile, "..", specifier),
      )
    : isCaseDependentFailure(specifier, containingFile, undefined));

const isCaseDependentFailure = (specifier: string, containingFile: string, url: unknown) => {
  const nodePath = process.getBuiltinModule("node:path");
  const name = /^(?:@[^/]*\/)?[^/]*/.exec(specifier)?.[0] ?? "";
  const segments = nodePath.dirname(containingFile).split("/").slice(1);
  const directories = [
    ...segments.map(
      (_segment, index) => `/${segments.slice(0, segments.length - index).join("/")}`,
    ),
    "/",
  ];
  const isPackage = !/^(?:\.\.?(?:\/|$)|\/|[A-Za-z][A-Za-z\d+.-]*:)/.test(specifier);
  return [
    ...(typeof url === "string" && url.startsWith("file:")
      ? [process.getBuiltinModule("node:url").fileURLToPath(url)]
      : []),
    ...(isPackage
      ? directories.flatMap((directory) => [
          nodePath.join(directory, "package.json"),
          nodePath.join(directory, "node_modules", name),
        ])
      : []),
  ].some(isCaseDependent);
};

const getNodeCode = (id: string) => {
  const binding: unknown = Reflect.get(process, "binding");
  const natives: unknown = typeof binding === "function" ? binding.call(process, "natives") : {};
  const code: unknown =
    typeof natives === "object" && natives !== null ? Reflect.get(natives, id) : undefined;
  return typeof code === "string" ? code : undefined;
};

const getNodeLocation = (id: string, number: number, column: number) => {
  const line = getNodeCode(id)?.split("\n")[number - 1];
  return line === undefined || column > line.length + 1
    ? undefined
    : `node:${id}:${number}\n${line}\n${line.slice(0, column - 1).replace(/[^\t]/g, " ")}^`;
};

const getThrowSource = (error: Error) => {
  if (/\nDid you mean to import [^\n]*\?$/.test(error.message)) {
    const id = "internal/modules/run_main";
    const code = getNodeCode(id) ?? "";
    const calls = [...code.matchAll(/^( *)triggerUncaughtException\(/gm)];
    return calls.length === 1
      ? getNodeLocation(
          id,
          code.slice(0, calls[0].index).split("\n").length,
          calls[0][1].length + 1,
        )
      : undefined;
  }
  const frame = /(?:^|\()node:(internal\/[^:()]+):(\d+):(\d+)\)?$/.exec(
    /\n {4}at ([^\n]*)/.exec(error.stack ?? "")?.[1] ?? "",
  );
  return frame === null ? undefined : getNodeLocation(frame[1], Number(frame[2]), Number(frame[3]));
};

const getRethrowSource = () => {
  const id = "internal/modules/esm/resolve";
  const code = getNodeCode(id) ?? "";
  const start = code.indexOf("\nfunction defaultResolve(");
  const rethrow = start === -1 ? null : /^( *)throw error;$/m.exec(code.slice(start));
  return rethrow === null
    ? undefined
    : getNodeLocation(
        id,
        code.slice(0, start + rethrow.index).split("\n").length,
        rethrow[1].length + 1,
      );
};

const parseNodeOptionsEnvVar = (nodeOptions: string) => {
  const envArgv: string[] = [];
  let isInString = false;
  let shouldStartArgument = true;
  for (let index = 0; index < nodeOptions.length; index++) {
    let character = nodeOptions[index];
    if (character === "\\" && isInString) {
      character = nodeOptions[++index];
    } else if (character === " " && !isInString) {
      shouldStartArgument = true;
      continue;
    } else if (character === '"') {
      isInString = !isInString;
      continue;
    }
    if (shouldStartArgument) {
      envArgv.push(character);
      shouldStartArgument = false;
    } else {
      envArgv[envArgv.length - 1] += character;
    }
  }
  return envArgv;
};

// Node runs the entry through its async loader once a flag preloads a module or loader, and reports the first throw there.
const getLinkedSyncSource = (error: Error) => {
  const args = [...process.execArgv, ...parseNodeOptionsEnvVar(process.env.NODE_OPTIONS ?? "")];
  if (
    args.some((argument) =>
      /^--(?:config-file|experimental-config-file|experimental-default-config-file)(?:=|$)/.test(
        argument,
      ),
    )
  ) {
    return undefined;
  }
  return args.some((argument) => /^--(?:import|experimental-loader|loader)(?:=|$)/.test(argument))
    ? getThrowSource(error)
    : getRethrowSource();
};

const isNodeErrorShape = (error: Error) => {
  const prototype: unknown = Object.getPrototypeOf(error);
  const base: unknown = typeof prototype === "object" ? Object.getPrototypeOf(prototype) : null;
  return (
    ["stack,code,message", "stack,code,url,message"].includes(
      Reflect.ownKeys(error).map(String).join(),
    ) &&
    typeof prototype === "object" &&
    prototype !== null &&
    Reflect.ownKeys(prototype).map(String).join() === "constructor,toString,Symbol(kIsNodeError)" &&
    ((base === Error.prototype && error.name === "Error") ||
      (base === TypeError.prototype && error.name === "TypeError"))
  );
};

const getFailure = (error: Error, code: string, isLinkedSync: boolean): ResolutionFailure => {
  const util = process.getBuiltinModule("node:util");
  const source = isLinkedSync ? getLinkedSyncSource(error) : getThrowSource(error);
  const inspected = util.inspect(error, {
    colors: false,
    customInspect: false,
    depth: Math.max(util.inspect.defaultOptions.depth ?? 2, 5),
  });
  const url: unknown = Reflect.get(error, "url");
  return {
    name: error.name,
    code,
    message: error.message,
    url: typeof url === "string" ? url : undefined,
    stderr:
      source === undefined
        ? undefined
        : `${source}\n\n${`${inspected}\n`.replace(/(?:\n {4}at [^\n]*?)+( \{)?(?=\n)/g, "$1").slice(0, -1)}`,
  };
};

const resolveWithNode = (
  module: NonNullable<ReturnType<typeof getNodeModule>>,
  specifier: string,
  containingFile: string,
  isRequire: boolean,
  isLinkedSync: boolean,
) => {
  const url = process.getBuiltinModule("node:url");
  try {
    if (isRequire) {
      const found = module.createRequire(containingFile).resolve(specifier);
      return {
        file: process.getBuiltinModule("node:path").isAbsolute(found) ? found : undefined,
        isMissing: false,
        failure: undefined,
      };
    }
    const found = resolveImport(module, specifier, containingFile);
    return {
      file: found?.startsWith("file:") === true ? url.fileURLToPath(found) : undefined,
      isMissing: false,
      failure: undefined,
    };
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      !RESOLUTION_ERRORS.has(String(error.code))
    ) {
      throw error;
    }
    const code = String(error.code);
    return {
      file: undefined,
      isMissing: true,
      failure: isRequire
        ? isRequireNotFound(error, specifier, containingFile)
          ? {
              name: "Error",
              code,
              message: `Cannot find module '${specifier}'`,
              url: undefined,
              stderr: undefined,
            }
          : undefined
        : DETERMINED_ERRORS.has(code) &&
            isNodeErrorShape(error) &&
            !isCaseDependentFailure(specifier, containingFile, Reflect.get(error, "url"))
          ? getFailure(error, code, isLinkedSync)
          : undefined,
    };
  }
};

const IMPORT_CONDITIONS = new Set(["node", "import", "module-sync", "node-addons"]);
const REQUIRE_CONDITIONS = new Set(["require", "node", "node-addons", "module-sync"]);

const PACKAGE_SPECIFIER = /^((?:@[^./\\%:][^/\\%:]*\/)?[^./\\%:@#][^/\\%:]*)(\/[^\\%:]*)?$/;

interface PackageConfig {
  name: string | undefined;
  exports: unknown;
  imports: unknown;
}

// The stop at a package.json that tla-ts can't read as Node does.
const getPackageStop = (literal: ts.StringLiteralLike, directory: string, reason: string) =>
  new TlaTypeScriptError(
    `tla-ts can't resolve ${literal.text} without Node, as ${directory}/package.json ${reason}`,
    literal,
  );

const readPackage = (
  system: ProgramSystem,
  directory: string,
  literal: ts.StringLiteralLike,
): PackageConfig | undefined => {
  const text = system.readFile(`${directory}/package.json`);
  if (text === undefined) return undefined;
  const parsed = parseJson(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw getPackageStop(literal, directory, "isn't a JSON object");
  }
  const fields = new Map(Object.entries(parsed));
  if (["name", "type"].some((key) => fields.has(key) && typeof fields.get(key) !== "string")) {
    throw getPackageStop(literal, directory, "has a name or a type that isn't a string");
  }
  const getMap = (key: string) => {
    const value = fields.get(key);
    if (typeof value === "string" && /^[[{]/.test(value)) {
      throw getPackageStop(literal, directory, `has ${key} of a string that Node parses as JSON`);
    }
    return typeof value === "string" || (typeof value === "object" && value !== null)
      ? value
      : undefined;
  };
  const name = fields.get("name");
  return {
    name: typeof name === "string" ? name : undefined,
    exports: getMap("exports"),
    imports: getMap("imports"),
  };
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
};

type Failure = "invalid-target" | "failure";

// Node rejects a . or .. or node_modules segment, but only warns of an empty one.
const INVALID_SEGMENT =
  /(^|\\|\/)((\.|%2e)(\.|%2e)?|(n|%6e|%4e)(o|%6f|%4f)(d|%64|%44)(e|%65|%45)(_|%5f)(m|%6d|%4d)(o|%6f|%4f)(d|%64|%44)(u|%75|%55)(l|%6c|%4c)(e|%65|%45)(s|%73|%53))(\\|\/|$)/i;

const resolveTarget = (
  packageUrl: URL,
  target: unknown,
  subpath: string,
  conditions: ReadonlySet<string>,
  isImports: boolean,
  getStop: (reason: string) => TlaTypeScriptError,
): URL | Failure | null | undefined => {
  if (typeof target === "string") {
    if (!target.startsWith("./")) {
      if (
        isImports &&
        !target.startsWith("/") &&
        !target.startsWith("../") &&
        !URL.canParse(target)
      ) {
        throw getStop(`imports ${JSON.stringify(target)}, another package`);
      }
      return "invalid-target";
    }
    if (INVALID_SEGMENT.test(target.slice(2))) return "invalid-target";
    const resolved = new URL(target, packageUrl);
    if (!resolved.pathname.startsWith(new URL(".", packageUrl).pathname)) return "invalid-target";
    if (subpath === "") return resolved;
    if (INVALID_SEGMENT.test(subpath)) return "failure";
    const replaced = URL.parse(resolved.href.replaceAll("*", () => subpath));
    if (replaced === null) throw getStop(`maps the subpath ${subpath} to no URL`);
    return replaced;
  }
  if (Array.isArray(target)) {
    const resolveFirst = (
      index: number,
      last: Failure | null | undefined,
    ): URL | Failure | null | undefined => {
      if (index === target.length) return last;
      const found = resolveTarget(
        packageUrl,
        target[index],
        subpath,
        conditions,
        isImports,
        getStop,
      );
      return found === undefined
        ? resolveFirst(index + 1, last)
        : found === null || found === "invalid-target"
          ? resolveFirst(index + 1, found)
          : found;
    };
    return target.length === 0 ? null : resolveFirst(0, undefined);
  }
  if (typeof target === "object" && target !== null) {
    const keys = Object.getOwnPropertyNames(target);
    if (
      keys.some((key) => `${Number(key)}` === key && Number(key) >= 0 && Number(key) < 2 ** 32 - 1)
    ) {
      return "failure";
    }
    for (const key of keys) {
      if (key !== "default" && !conditions.has(key)) continue;
      const found = resolveTarget(
        packageUrl,
        Reflect.get(target, key),
        subpath,
        conditions,
        isImports,
        getStop,
      );
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return target === null ? null : "invalid-target";
};

const comparePatternKeys = (left: string, right: string) => {
  const aIndex = left.indexOf("*");
  const bIndex = right.indexOf("*");
  const aBase = aIndex === -1 ? left.length : aIndex + 1;
  const bBase = bIndex === -1 ? right.length : bIndex + 1;
  return aBase !== bBase
    ? Math.sign(bBase - aBase)
    : aIndex === -1
      ? 1
      : bIndex === -1
        ? -1
        : Math.sign(right.length - left.length);
};

const resolveMap = (
  packageUrl: URL,
  map: object,
  request: string,
  conditions: ReadonlySet<string>,
  isImports: boolean,
  getStop: (reason: string) => TlaTypeScriptError,
) => {
  if (Object.hasOwn(map, request) && !request.includes("*") && !request.endsWith("/")) {
    return resolveTarget(packageUrl, Reflect.get(map, request), "", conditions, isImports, getStop);
  }
  const best = Object.getOwnPropertyNames(map).reduce<{ key: string; subpath: string } | undefined>(
    (found, key) => {
      const index = key.indexOf("*");
      const trailer = key.slice(index + 1);
      return index !== -1 &&
        request.startsWith(key.slice(0, index)) &&
        request.length >= key.length &&
        request.endsWith(trailer) &&
        comparePatternKeys(found?.key ?? "", key) === 1 &&
        key.lastIndexOf("*") === index
        ? { key, subpath: request.slice(index, request.length - trailer.length) }
        : found;
    },
    undefined,
  );
  return best === undefined
    ? undefined
    : resolveTarget(
        packageUrl,
        Reflect.get(map, best.key),
        best.subpath,
        conditions,
        isImports,
        getStop,
      );
};

const resolvePackageMap = (
  system: ProgramSystem,
  directory: string,
  request: string,
  config: PackageConfig,
  conditions: ReadonlySet<string>,
  isImports: boolean,
  literal: ts.StringLiteralLike,
) => {
  const getStop = (reason: string) => getPackageStop(literal, directory, reason);
  const packageUrl = new URL(`file://${directory}/package.json`);
  if (packageUrl.pathname !== `${directory}/package.json`)
    throw getStop("is at a path that a URL encodes");
  const exports = config.exports;
  const keys =
    typeof exports === "object" && exports !== null && !Array.isArray(exports)
      ? Object.getOwnPropertyNames(exports)
      : undefined;
  const isCondition = (key: string) => key === "" || !key.startsWith(".");
  const isSugar = keys === undefined || (keys.length > 0 && isCondition(keys[0]));
  const map = isImports ? config.imports : isSugar ? { ".": exports } : exports;
  const isFailed = isImports
    ? request === "#" || request.endsWith("/")
    : keys?.some((key) => isCondition(key) !== isSugar) === true;
  const found =
    isFailed || typeof map !== "object" || map === null || Array.isArray(map)
      ? undefined
      : resolveMap(packageUrl, map, request, conditions, isImports, getStop);
  if (!(found instanceof URL)) return undefined;
  if (found.search !== "" || found.hash !== "")
    throw getStop(`maps ${request} to a URL with a query or a fragment`);
  const path = found.pathname;
  if (/%2F|%5C/i.test(path)) return undefined;
  if (path.includes("%") || path.endsWith("/"))
    throw getStop(`maps ${request} to the path ${path}`);
  return system.fileExists(path) ? system.realpath(path) : undefined;
};

const resolvePackage = (
  system: ProgramSystem,
  literal: ts.StringLiteralLike,
  containingFile: string,
  isRequire: boolean,
) => {
  const specifier = literal.text;
  if (isNodeModule(specifier)) return { file: undefined, isMissing: false };
  const conditions = isRequire ? REQUIRE_CONDITIONS : IMPORT_CONDITIONS;
  const segments = system.resolvePath(containingFile).split("/").slice(0, -1);
  const directories = segments.map((_segment, index) =>
    segments.slice(0, segments.length - index).join("/"),
  );
  // Node's require stops its search for a file's own package.json short of the root.
  const boundary = directories.findIndex((directory) => directory.endsWith("/node_modules"));
  const scope = directories
    .slice(0, boundary === -1 ? undefined : boundary)
    .find(
      (directory) =>
        (!isRequire || directory !== "") && system.fileExists(`${directory}/package.json`),
    );
  const own = scope === undefined ? undefined : readPackage(system, scope, literal);
  if (specifier.startsWith("#") && (!isRequire || own?.imports !== undefined)) {
    const file =
      scope === undefined || own === undefined
        ? undefined
        : resolvePackageMap(system, scope, specifier, own, conditions, true, literal);
    return { file, isMissing: file === undefined };
  }
  const parts = PACKAGE_SPECIFIER.exec(specifier);
  if (parts === null) {
    throw new TlaTypeScriptError(`tla-ts can't resolve ${specifier} without Node`, literal);
  }
  const name = parts[1];
  const subpath = `.${parts[2] ?? ""}`;
  const resolveIn = (directory: string, config: PackageConfig | undefined) => {
    if (config?.exports === undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't resolve ${specifier} without Node, as ${directory} has no exports`,
        literal,
      );
    }
    const file = resolvePackageMap(system, directory, subpath, config, conditions, false, literal);
    return { file, isMissing: file === undefined };
  };
  if (
    scope !== undefined &&
    own?.name !== undefined &&
    (specifier === own.name || specifier.startsWith(`${own.name}/`)) &&
    own.exports !== undefined
  ) {
    if (own.name !== name) {
      throw new TlaTypeScriptError(
        `tla-ts can't resolve ${specifier} without Node, as its own package's name is ${own.name}`,
        literal,
      );
    }
    return resolveIn(scope, own);
  }
  for (const directory of directories) {
    if (isRequire && directory.endsWith("/node_modules")) continue;
    const modules = `${directory}/node_modules`;
    const found = `${modules}/${name}`;
    // Node's import takes the first package's directory, and its require the first with exports.
    if (
      system.directoryExists(found) ||
      (isRequire &&
        ["", ".js", ".json", ".node", ".ts", ".cts", ".mts"].some((extension) =>
          system.fileExists(`${modules}/${specifier}${extension}`),
        ))
    ) {
      return resolveIn(
        found,
        system.directoryExists(found) ? readPackage(system, found, literal) : undefined,
      );
    }
  }
  return { file: undefined, isMissing: !isRequire };
};

interface ModuleResolution {
  options: ts.CompilerOptions;
  cache: ts.ModuleResolutionCache;
}

// Node 26.15 loads an entry that it runs as an ES module, and links its graph, synchronously.
export const isLinkedSyncEntry = (entry: string, system: ProgramSystem) => {
  const absolute = system.resolvePath(entry);
  return (
    /\.m[jt]s$/.test(absolute) ||
    (!/\.c[jt]s$/.test(absolute) && getPackageType(absolute, system) === "module")
  );
};

export const createModuleResolver = (entry: string, system: ProgramSystem) => {
  const entryProject = getProject(entry, system);
  const resolutions = new Map<ts.ParsedCommandLine | undefined, ModuleResolution>();
  const getResolution = (project: ts.ParsedCommandLine | undefined) => {
    const found = resolutions.get(project);
    if (found !== undefined) return found;
    const options: ts.CompilerOptions = {
      ...(project === undefined ? NODE_OPTIONS : getProjectOptions(project.options)),
      allowJs: true,
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
      noDtsResolution: true,
    };
    const resolution = {
      options,
      cache: ts.createModuleResolutionCache(system.getCurrentDirectory(), (name) => name, options),
    };
    resolutions.set(project, resolution);
    return resolution;
  };
  const module = system.isHost ? getNodeModule() : undefined;
  const isLinkedSync = isLinkedSyncEntry(entry, system);
  return (literal: ts.StringLiteralLike, isRequire: boolean) => {
    const specifier = literal.text;
    const containingFile = literal.getSourceFile().fileName;
    const resolution = getResolution(getProject(containingFile, system) ?? entryProject);
    const options = resolution.options;
    const manifest = specifier.startsWith("#")
      ? getPackageManifest(system.resolvePath(containingFile), system)
      : undefined;
    const typeScriptModule =
      manifest !== undefined &&
      hasImportsTarget(Reflect.get(Object(parseJson(system.readFile(manifest) ?? "")), "imports"))
        ? undefined
        : ts.resolveModuleName(
            specifier,
            containingFile,
            options,
            system,
            resolution.cache,
            undefined,
            isRequire ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
          ).resolvedModule;
    const typeScriptFile = typeScriptModule?.resolvedFileName;
    const named = /^\.\.?(?:\/|$)/.test(specifier)
      ? decodeURIComponent(new URL(specifier, `file://${containingFile}`).pathname)
      : undefined;
    if (
      !isRequire &&
      /\.[cm]?tsx?$/.test(containingFile) &&
      named !== undefined &&
      !system.fileExists(named) &&
      !system.directoryExists(named) &&
      typeScriptFile?.replace(/\.([cm]?)tsx?$/, ".$1js") === named
    ) {
      return { file: typeScriptFile, isMissing: false, failure: undefined };
    }
    const withNode =
      module === undefined
        ? undefined
        : resolveWithNode(module, specifier, containingFile, isRequire, isLinkedSync);
    if (
      !isRequire &&
      options.moduleResolution === ts.ModuleResolutionKind.Bundler &&
      withNode?.file === undefined &&
      typeScriptModule?.isExternalLibraryImport === false &&
      (named !== undefined ||
        Object.keys(options.paths ?? {}).some((pattern) => {
          const star = pattern.indexOf("*");
          return star === -1
            ? specifier === pattern
            : specifier.length >= pattern.length - 1 &&
                specifier.startsWith(pattern.slice(0, star)) &&
                specifier.endsWith(pattern.slice(star + 1));
        }))
    ) {
      const resolved = typeScriptModule.resolvedFileName;
      const base = resolved.slice(0, resolved.lastIndexOf("."));
      const candidates = BUNDLER_EXTENSIONS.map((extension) => `${base}${extension}`).filter(
        (candidate) => system.fileExists(candidate),
      );
      if (!specifier.endsWith(resolved.slice(base.length)) && candidates.length > 1) {
        throw new TlaTypeScriptError(
          `tla-ts can't tell which of ${candidates.map((candidate) => candidate.slice(candidate.lastIndexOf("/") + 1)).join(", ")} a bundler loads for ${specifier}, as bundlers pick different ones`,
          literal,
        );
      }
      return { file: resolved, isMissing: false, failure: undefined };
    }
    const node =
      withNode ??
      (!system.isHost && !/^(?:\.\.?(?:\/|$)|\/)/.test(specifier)
        ? resolvePackage(system, literal, containingFile, isRequire)
        : undefined);
    const file =
      node !== undefined
        ? node.file
        : typeScriptFile !== undefined &&
            typeScriptFile === named &&
            !(isRequire && /\.[cm]?tsx?$/.test(typeScriptFile))
          ? typeScriptFile
          : undefined;
    return {
      file,
      isMissing: node?.isMissing === true,
      failure: withNode?.failure,
    };
  };
};

const getPackageManifest = (path: string, system: ProgramSystem): string | undefined => {
  const directory = path.slice(0, Math.max(path.lastIndexOf("/"), 1));
  const manifest = `${directory === "/" ? "" : directory}/package.json`;
  if (system.fileExists(manifest)) return manifest;
  return directory === "/" ? undefined : getPackageManifest(directory, system);
};

export const isTypelessModule = (path: string, system = getHostSystem()) => {
  const absolute = system.resolvePath(path);
  return (
    !/\.m[jt]s$/.test(absolute) &&
    !absolute.includes("/node_modules/") &&
    getPackageManifest(absolute, system) !== undefined &&
    getPackageType(absolute, system) === undefined
  );
};

const getPackageType = (path: string, system: ProgramSystem) => {
  const manifest = getPackageManifest(path, system);
  const type: unknown =
    manifest === undefined ? undefined : JSON.parse(system.readFile(manifest) ?? "{}").type;
  return type === "commonjs" || type === "module" ? type : undefined;
};

export const getTypeModuleManifest = (path: string, system: ProgramSystem) => {
  const absolute = system.resolvePath(path);
  return absolute.endsWith(".js") && getPackageType(absolute, system) === "module"
    ? getPackageManifest(absolute, system)
    : undefined;
};

const hasImportsTarget = (value: unknown): boolean =>
  typeof value === "string"
    ? value.startsWith("#")
    : typeof value === "object" && value !== null && Object.values(value).some(hasImportsTarget);

export const hasModuleSyntax = (path: string, text: string) =>
  containsModuleSyntax(
    path,
    /\.[cm]?ts$/.test(path)
      ? stripTypes(ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS))
      : text,
  );

export const getStaticModuleFormat = (
  path: string,
  system = getHostSystem(),
): "module" | "commonjs" | undefined => {
  const absolute = system.resolvePath(path);
  return ts.getImpliedNodeFormatForFile(absolute, undefined, system, NODE_OPTIONS) ===
    ts.ModuleKind.ESNext
    ? "module"
    : /\.c[jt]s$/.test(absolute) || getPackageType(absolute, system) !== undefined
      ? "commonjs"
      : undefined;
};

export const getModuleFormat = (
  path: string,
  text: string,
  system = getHostSystem(),
): "module" | "commonjs" => {
  const absolute = system.resolvePath(path);
  return (
    getStaticModuleFormat(absolute, system) ??
    (hasModuleSyntax(absolute, text) ? "module" : "commonjs")
  );
};

export const getTypelessManifest = (path: string, text: string, system: ProgramSystem) => {
  const absolute = system.resolvePath(path);
  return /\.[jt]s$/.test(absolute) &&
    isTypelessModule(absolute, system) &&
    hasModuleSyntax(absolute, text)
    ? getPackageManifest(absolute, system)
    : undefined;
};
