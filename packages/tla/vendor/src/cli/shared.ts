import { fileSystem } from "../file-system";
import { delimiter, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  getErrorExitCode,
  TlaConfigError,
  TlaError,
  TlaEvaluationError,
  TlaWarningAsError,
} from "../errors";
import { getMessageExitStatus } from "../exit-codes";
import { SANY_174_STANDARD_MODULE_NAMES } from "../sany/standard-loader";
import { getJarEntryNames } from "../tlc/jar";
import type { TlcVersion } from "../tlc/version";
import {
  createMessagePrinter,
  formatInnerMessage,
  getCodedMessage,
  MESSAGE_CODE,
  MESSAGE_LEVEL,
  type MessagePrinter,
} from "../tlc/messages";

const GLOB_CHARACTERS = /[*?[{]/;

export const isProgramPath = (path: string) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path);

export const isProgramArgument = (argument: string) =>
  isProgramPath(argument) || GLOB_CHARACTERS.test(argument);

interface InputPath {
  path: string;
  isGlobbed: boolean;
}

export const getInputPaths = (paths: string[]): InputPath[] =>
  paths.flatMap((argument): InputPath[] =>
    GLOB_CHARACTERS.test(argument) && !fileSystem.existsSync(argument)
      ? fileSystem
          .globSync(argument)
          .sort()
          .map((path) => ({ path, isGlobbed: true }))
      : [{ path: argument, isGlobbed: false }],
  );

export const getJavaPath = (path: string) => path.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");

export const resolveModulePath = (directory: string, fileName: string) =>
  getJavaPath(directory === "" ? fileName : `${directory}/${fileName}`);

export const findModuleFile = (directories: string[], name: string) =>
  directories
    .map((directory) => resolveModulePath(directory, `${name}.tla`))
    .find(fileSystem.existsSync);

export const createModuleLoader = (directories: string[]) => (name: string) => {
  const path = findModuleFile(directories, name);
  return path === undefined ? undefined : fileSystem.readFileSync(path, "utf8");
};

export const printMissingFile = (userDirectory: string, fileName: string, directories: string[]) =>
  console.error(
    `File does not exist: ${userDirectory}/${fileName} while looking in these directories: ${userDirectory}, ${directories.join(", ")}, classpath:/tla2sany/StandardModules, classpath:/`,
  );

export const getStandardModulesUrl = (jar: string) =>
  `jar:file:${pathToFileURL(resolve(jar)).pathname}!/tla2sany/StandardModules/`;

export const getTopLevelExitCode = (error: TlaError) =>
  error instanceof TlaWarningAsError ? getMessageExitStatus(error.code) : getErrorExitCode(error);

export const printError = (error: TlaError, printer: MessagePrinter) => {
  if (error instanceof TlaConfigError || error instanceof TlaEvaluationError) {
    const coded = getCodedMessage(error.message);
    const code =
      error instanceof TlaWarningAsError
        ? error.code
        : coded && !coded.isEvalException
          ? coded.code
          : MESSAGE_CODE.general;
    return printer.print(
      code,
      MESSAGE_LEVEL.error,
      formatInnerMessage(code, error.message, printer.isTool),
    );
  }
  console.error(`${error.name}: ${error.message}`);
};

export const reportErrors = async (
  run: () => number | Promise<number>,
  printer = createMessagePrinter({ isTool: false }),
) => {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof TlaError)) throw error;
    printError(error, printer);
    return getTopLevelExitCode(error);
  }
};

export const printMissingFile174 = (path: string, libraries: string[], jar: string | undefined) =>
  console.error(
    `File does not exist: ${isAbsolute(path) ? path : `${process.cwd()}/${path}`} while looking in these directories: ${[...libraries, ...(jar === undefined ? [] : [getStandardModulesUrl(jar)])].join(", ")}`,
  );

export const toLibraryPath = (directory: string) =>
  directory.endsWith("/") ? directory : `${directory}/`;

export const reportMissingModules174 =
  (loadModule: (name: string) => string | undefined, onMissing: (fileName: string) => void) =>
  (name: string) => {
    const text = loadModule(name);
    if (text === undefined && !SANY_174_STANDARD_MODULE_NAMES.has(name)) onMissing(`${name}.tla`);
    return text;
  };

export interface JavaProperties {
  systemProperties: Map<string, string>;
  libraries: string[];
  classPath?: string;
  tlcVersion?: TlcVersion;
  // The modules TLC overrides in Java, which the classes beside the class path's TLCOverrides name.
  overriddenModules?: ReadonlySet<string>;
}

export const getToolsJar = (java: JavaProperties) =>
  java.classPath?.split(delimiter).find((entry) => entry.endsWith(".jar"));

const TLC_OVERRIDES_DIRECTORY = "tlc2/overrides/";

const TLC_OVERRIDES = `${TLC_OVERRIDES_DIRECTORY}TLCOverrides.class`;

export const getOverriddenModules = (java: JavaProperties) => {
  const names = java.classPath
    ?.split(delimiter)
    .filter((entry) => entry.endsWith(".jar") && fileSystem.existsSync(entry))
    .map((jar) => getJarEntryNames(jar, TLC_OVERRIDES_DIRECTORY))
    .find((entries) => entries.includes(TLC_OVERRIDES));
  return (
    names &&
    new Set(names.flatMap((name) => /^tlc2\/overrides\/(\w+)\.class$/.exec(name)?.[1] ?? []))
  );
};
