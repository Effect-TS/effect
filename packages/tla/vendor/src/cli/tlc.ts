import { fileSystem } from "../file-system";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setFlagsFromString } from "node:v8";
import type { CheckOptions, LearnedSpec, ModuleOperator, CheckStatus, Violation } from "../check";
import { parseConfig } from "../config";
import {
  TlaConfigError,
  TlaError,
  TlaEvaluationError,
  TlaFeatureUnsupportedError,
  TlaFileError,
  TlaMissingCheckpointError,
  TlaOutOfMemoryError,
  TlaStackLimitError,
  TlaStackOverflowError,
  TlaSyntaxError,
  TlaTypeScriptError,
  createStackOverflowError,
  getErrorCode,
  getUnexpectedException,
  isStackOverflow,
  STACK_OVERFLOW_MESSAGE,
  TlaSanyFatalError,
} from "../errors";
import { EXIT_STATUS, setExitCode } from "../exit-codes";
import { trimJava } from "../java-string";
import { check } from "../parallel";
import { extractModule, getMonolithSection, parseModule } from "../parser";
import { CHECK_STACK_MB } from "../worker";
import { checkSharedGroups, getSharedGroup } from "./shared-groups";
import type { CliSettings } from "../search";
import { getDotHeader, type StateDump } from "../state-graph";
import {
  getSanyStandardModuleText,
  SANY_174_STANDARD_MODULE_NAMES,
  SANY_STANDARD_MODULE_NAMES,
} from "../sany/standard-loader";
import type { SanyModuleOrigin } from "../sany/report";
import { getTlcFingerprint } from "../tlc/fingerprint";
import type { TlcVersion } from "../tlc/version";
import {
  createMessagePrinter,
  formatTlcDate,
  formatNestedMessage,
  formatTlcDuration,
  MESSAGE_CODE,
  MESSAGE_LEVEL,
  type MessagePrinter,
  OUT_OF_MEMORY_MESSAGE,
  zeroPad,
} from "../tlc/messages";
import {
  drawSeeds,
  parseTlcArguments,
  type DumpArgument,
  type SeededArguments,
  type TlcArguments,
} from "./tlc-arguments";
import {
  getClassPath,
  printCheckProgress,
  printCommandLineError,
  printDepthFirst,
  printResult,
  printSimulation,
  printStartupBanner,
  printWelcome,
  type Timing,
} from "./tlc-output";
import {
  createModuleLoader,
  findModuleFile,
  getInputPaths,
  getJavaPath,
  getToolsJar,
  getStandardModulesUrl,
  getTopLevelExitCode,
  printError,
  printMissingFile,
  printMissingFile174,
  reportErrors,
  isProgramArgument,
  isProgramPath,
  reportMissingModules174,
  resolveModulePath,
  toLibraryPath,
  type JavaProperties,
} from "./shared";
import type { CompiledSpec } from "../compile";
import type { CompiledInput } from "./typescript";
import {
  clearHeldOutput,
  getHeldExports,
  getHeldOutput,
  type HeldOutput,
  markCheckedExport,
  releaseHeldOutput,
  reportFileChecked,
} from "./held-output";

const EXIT_CODES: Record<CheckStatus, number> = {
  success: EXIT_STATUS.success,
  "assumption-violation": EXIT_STATUS.assumptionViolation,
  deadlock: EXIT_STATUS.deadlock,
  "invariant-violation": EXIT_STATUS.safetyViolation,
  "property-violation": EXIT_STATUS.safetyViolation,
  "liveness-violation": EXIT_STATUS.livenessViolation,
  "postcondition-violation": EXIT_STATUS.assumptionViolation,
  "periodic-violation": EXIT_STATUS.assumptionViolation,
  error: EXIT_STATUS.error,
};

const getStateDump = (dump: DumpArgument, isDiffTrace: boolean): StateDump => {
  const format = dump.dotFormat;
  if (format === undefined) return { path: dump.path };
  return {
    path: dump.path,
    dot: true,
    colorize: format.includes("colorize"),
    actionLabels: format.includes("actionlabels"),
    snapshot: format.includes("snapshot"),
    constrained: format.includes("constrained"),
    stuttering: format.includes("stuttering"),
    strict: format.includes("strict"),
    isDiffTrace,
  };
};

// Deviation from TLC: Java names the directory by a random unsigned long, and tla-ts by what the directory holds, so that each run of a spec prints the same files.
const getTemporaryName = (contents: string) => getTlcFingerprint([contents]).toString();

// TLC creates the metadir before it parses, and prints the real path of each file it extracts there.
const getRealPath = (path: string) => {
  let existing = resolve(path);
  while (!fileSystem.existsSync(existing)) existing = dirname(existing);
  return join(fileSystem.realpathSync(existing), relative(existing, resolve(path)));
};

const getLocatedPath = (path: string) =>
  getJavaPath(isAbsolute(path) ? path : `${process.cwd()}/${path}`);

const getFileUri = (path: string) =>
  `file:${path.replace(/[^\w\-.!~*'():@&=+$,;/\P{ASCII}]|[\p{Cc}\p{Z}]/gu, (character) => encodeURIComponent(character))}`;

const getLibraryDirectoryName = (specPath: string) => `tlc-${getTemporaryName(resolve(specPath))}`;

const createFileDescriber = (
  specPath: string,
  directories: string[],
  java: JavaProperties,
  temporary: string,
  metadir: string | undefined,
  version: TlcVersion,
) => {
  const temporaryDirectory = getRealPath(temporary);
  const libraryDirectory = join(temporaryDirectory, getLibraryDirectoryName(specPath));
  const jar = getToolsJar(java);
  const rootName = basename(specPath, ".tla");
  const rootPath = getLocatedPath(specPath);
  const describeLocatedFile = (path: string) => {
    const realPath = fileSystem.realpathSync(path);
    return realPath === path || version === "1.7.4"
      ? realPath
      : `${realPath} (${getFileUri(path)})`;
  };
  return (name: string, origin: SanyModuleOrigin) => {
    const fileName = `${name}.tla`;
    if (origin === "file") {
      return describeLocatedFile(
        name === rootName
          ? rootPath
          : getLocatedPath(findModuleFile(directories, name) ?? specPath),
      );
    }
    if (version === "1.7.4") return join(temporaryDirectory, fileName);
    if (origin === "root file") {
      const directory = metadir === undefined ? temporaryDirectory : getRealPath(metadir);
      const root = fileSystem.realpathSync(specPath);
      return `${join(directory, getTemporaryName(`${root} ${name}`), fileName)} (${rootPath})`;
    }
    const copy = join(libraryDirectory, fileName);
    return jar === undefined ? copy : `${copy} (${getStandardModulesUrl(jar)}${fileName})`;
  };
};

const getEmbeddedConfig = (contents: string, name: string) => {
  const marker = new RegExp(
    `^-{4,}[ \\t\\v\\f]*CONFIG[ \\t\\v\\f]+${name.replace(/\W/g, "\\$&")}[ \\t\\v\\f]*-{4,}$`,
  );
  const section = getMonolithSection(contents, (line) => marker.test(line));
  return `${trimJava(section?.lines.slice(1, section.isEnded ? -1 : undefined).join("\n") ?? "")}\n`;
};

const getJavaParent = (path: string) => {
  const normalized = getJavaPath(path);
  const separator = normalized.lastIndexOf("/");
  return separator === -1 ? "." : normalized.slice(0, Math.max(separator, 1));
};

const resolveJavaPath = (directory: string, name: string) =>
  directory.endsWith("/") ? `${directory}${name}` : `${directory}/${name}`;

const getTraceSpecLocation = (
  args: TlcArguments,
  version: TlcVersion,
  mainFile: string,
  startTime: number,
) => {
  const isGenerated =
    version !== "1.7.4" &&
    (args.isTraceSpecForced ||
      (!args.isTraceSpecDisabled &&
        !args.isTool &&
        !args.isContinued &&
        !basename(mainFile).includes("_TTrace")));
  if (!isGenerated) return undefined;
  const output = args.traceSpecPath;
  const module = `${basename(mainFile)}_TTrace_${Math.floor(startTime / 1000)}`;
  const location =
    output === undefined
      ? { directory: getJavaParent(mainFile), module }
      : output.toLowerCase().endsWith(".tla")
        ? { directory: getJavaParent(output), module: basename(output).replace(/\.tla$/, "") }
        : { directory: getJavaPath(output), module };
  return {
    ...location,
    traceFile: args.isTraceBinaryDisabled
      ? undefined
      : resolveJavaPath(location.directory, `${location.module}.bin`),
  };
};

const JAVA_FILE_ERRORS: Record<string, string> = {
  ENOENT: "No such file or directory",
  ENOTDIR: "Not a directory",
  EISDIR: "Is a directory",
  EACCES: "Permission denied",
};

const toJavaFileError = (path: string, error: unknown) => {
  const code = getErrorCode(error);
  const reason = code === undefined ? undefined : JAVA_FILE_ERRORS[code];
  return code === undefined || reason === undefined ? error : new TlaFileError(path, code, reason);
};

const readJavaFile = (path: string) => {
  try {
    return fileSystem.readFileSync(path);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") return undefined;
    throw toJavaFileError(path, error);
  }
};

const writeJavaFile = (path: string, content: string | Uint8Array) => {
  try {
    fileSystem.writeFileSync(path, content);
  } catch (error) {
    throw toJavaFileError(path, error);
  }
};

// Java's File#mkdirs reports a failure only through its result, which TLC ignores.
const makeJavaDirectory = (path: string) => {
  try {
    fileSystem.mkdirSync(path, { recursive: true });
  } catch (error) {
    if (getErrorCode(error) === undefined) throw error;
  }
};

// Deviation from TLC: FileUtil#makeMetaDir creates the metadir on every run and dies with an uncaught TLCRuntimeException when it can't, where tla-ts writes no states and creates it only for a ${metadir} dump.
const createMetadir = (args: TlcArguments) => {
  const now = new Date();
  const name = `${zeroPad(now.getFullYear() % 100)}-${zeroPad(now.getMonth() + 1)}-${zeroPad(now.getDate())}-${zeroPad(now.getHours())}-${zeroPad(now.getMinutes())}-${zeroPad(now.getSeconds())}.${zeroPad(now.getMilliseconds(), 3)}`;
  const directory = join(args.metadir ?? "states", name);
  fileSystem.mkdirSync(directory, { recursive: true });
  return directory;
};

const checkSpec = async (
  specPath: string,
  args: SeededArguments,
  dump: StateDump | undefined,
  java: JavaProperties,
  printer: MessagePrinter,
  held: HeldOutput | undefined,
  compiled?: CompiledInput,
) => {
  const version = printer.version;
  printWelcome(printer);
  const temporary = java.systemProperties.get("java.io.tmpdir") ?? tmpdir();
  // Deviation from TLC: FilenameToStream.java:185 prints this and returns null, so TLC fails with an NPE at the first standard module, where tla-ts reads its own copy and checks the spec.
  if (version !== "1.7.4" && !fileSystem.existsSync(temporary)) {
    console.error(
      `java.nio.file.NoSuchFileException: ${getJavaPath(`${temporary}/${getLibraryDirectoryName(specPath)}`)}`,
    );
  }
  const recoverDirectory = args.recoverDirectory;
  if (recoverDirectory !== undefined) {
    // Deviation from TLC: it reads vars.chkpt unchecked and reports a missing checkpoint as an unexpected FileNotFoundException.
    throw fileSystem.existsSync(join(recoverDirectory, "vars.chkpt"))
      ? new TlaFeatureUnsupportedError(
          `tla-ts can't recover a model check from the checkpoint in ${recoverDirectory}.`,
        )
      : new TlaMissingCheckpointError(recoverDirectory);
  }
  if (args.isCheckpointRequested) {
    throw new TlaFeatureUnsupportedError("tla-ts doesn't write checkpoints.");
  }
  const timing: Timing = {
    startTime: Date.now(),
    livenessStartTime: undefined,
    isParsed: false,
    lastProgress: undefined,
  };
  const printFinished = () => {
    const runtime = Date.now() - timing.startTime;
    printer.print(
      MESSAGE_CODE.finished,
      MESSAGE_LEVEL.none,
      `Finished in ${printer.isTool ? `${runtime}ms` : formatTlcDuration(runtime)} at (${formatTlcDate(new Date())})`,
    );
  };
  const directory = dirname(specPath);
  const isAbsoluteSpec = isAbsolute(specPath);
  // TLC searches the working directory before the directory of a relative spec path.
  const userDirectory = isAbsoluteSpec ? directory : process.cwd();
  // Deviation from TLC: TLC drops -DTLA-Library for a relative spec path with a directory part, and tla-ts searches it after that directory.
  const libraries = [
    ...(isAbsoluteSpec || directory === "." ? [] : [directory]),
    ...java.libraries,
  ];
  const directories = [userDirectory, ...libraries];
  const loadFile = createModuleLoader(directories);
  const loadModule = (name: string) => compiled?.loadModule(name) ?? loadFile(name);
  const missingTrace =
    version === "1.7.4"
      ? undefined
      : args.communityTraceModules.find((trace) => loadModule(trace.module) === undefined);
  if (missingTrace !== undefined) {
    printer.print(
      MESSAGE_CODE.parsingFailedWithDetail,
      MESSAGE_LEVEL.error,
      `Parsing or semantic analysis failed.\n-dumpTrace ${missingTrace.format} requires the CommunityModules (https://github.com/tlaplus/CommunityModules) on the classpath, but TLC cannot find its module ${missingTrace.module}.`,
    );
    printFinished();
    return EXIT_STATUS.specParseError;
  }
  printStartupBanner(printer, args);
  const configPath = args.configPath ?? specPath.replace(/\.tla$/, ".cfg");
  const compiledConfig = args.configPath === undefined ? compiled?.config : undefined;
  if (compiledConfig === undefined && !fileSystem.existsSync(configPath)) {
    printer.print(
      MESSAGE_CODE.configFileError,
      MESSAGE_LEVEL.error,
      `TLC encountered the following error when trying to read the configuration file ${configPath}:\nFile not found.`,
    );
    return EXIT_STATUS.configParseError;
  }
  const fileName = basename(specPath, ".tla");
  const printParsingFailed = () =>
    printer.print(
      MESSAGE_CODE.parsingFailed,
      MESSAGE_LEVEL.error,
      "Parsing or semantic analysis failed.",
    );
  // A script that fails as Node would run it exits as Node does.
  const getNodeExit = compiled?.isScript ? (await import("./typescript")).getNodeExit : undefined;
  const isLimitStop =
    compiled === undefined ? undefined : (await import("./typescript")).isLimitStop;
  const isLoweredStop =
    compiled?.isLowered === true ? (await import("./typescript")).isLoweredStop : undefined;
  const dropLoweredRun = (message: string | undefined) =>
    message !== undefined &&
    held !== undefined &&
    isLoweredStop?.(message) === true &&
    clearHeldOutput(held);
  const getScriptExit = (message: string) => {
    const nodeExit = getNodeExit?.(message);
    if (nodeExit === undefined) return undefined;
    process.stderr.write(nodeExit.stderr);
    printFinished();
    return nodeExit.code;
  };
  const counted =
    compiled?.exportCounts === undefined
      ? undefined
      : {
          counts: compiled.exportCounts,
          name: basename(compiled.path),
          frame: await import("../typescript/spec/export-lines"),
        };
  let skippedExports = 0;
  const getExportLinesOfRun = () =>
    counted?.frame.getExportLines(
      { ...counted.counts, called: counted.counts.called - skippedExports },
      counted.name,
    );
  const printFailure = (failure: TlaError) => {
    const error =
      compiled !== undefined && failure instanceof TlaStackOverflowError
        ? new TlaStackLimitError(CHECK_STACK_MB)
        : failure;
    if (error instanceof TlaSyntaxError) {
      printParsingFailed();
    } else {
      printError(error, printer);
    }
    const exitCode = getTopLevelExitCode(error);
    if (exitCode !== EXIT_STATUS.abort) printFinished();
    return exitCode;
  };
  const readConfig = (programConfig: string | undefined) => {
    try {
      const read = parseConfig(
        args.configPath === undefined && programConfig !== undefined
          ? programConfig
          : [
              configPath.endsWith(".tla")
                ? getEmbeddedConfig(
                    fileSystem.readFileSync(configPath, "utf8"),
                    configPath.replaceAll(".tla", ""),
                  )
                : fileSystem.readFileSync(configPath, "utf8"),
              ...(programConfig?.split("\n").filter((line) => line.startsWith("CONSTANT")) ?? []),
            ].join("\n"),
        version,
      );
      // A script ends where Node's process exits, and a module's exports can always be called again.
      if (
        !args.isDeadlockChecked ||
        compiled?.isScript ||
        (compiled !== undefined && !args.isModuleDeadlockChecked)
      ) {
        read.checkDeadlock = false;
      }
      return read;
    } catch (error) {
      if (!(error instanceof TlaConfigError)) throw error;
      return error;
    }
  };
  const config = readConfig(compiled?.config);
  if (config instanceof TlaConfigError && version === "1.7.4") {
    printer.print(
      MESSAGE_CODE.general,
      MESSAGE_LEVEL.error,
      `${getUnexpectedException("tlc2.tool.ConfigFileException")}${formatNestedMessage(config.message, printer.isTool)}`,
    );
    printFinished();
    return EXIT_STATUS.error;
  }
  if (config instanceof TlaConfigError) return printFailure(config);
  const traceSpec = getTraceSpecLocation(
    args,
    version,
    specPath.replace(/\.tla$/, ""),
    timing.startTime,
  );
  const getOperatorModules = (kind: ModuleOperator["kind"]) =>
    args.moduleOperators
      .filter((operator) => operator.kind === kind)
      .map((operator) => operator.module);
  if (printer.isTool) {
    printer.print(MESSAGE_CODE.startingSany, MESSAGE_LEVEL.none, "Starting SANY...");
  }
  const specName = isAbsoluteSpec ? fileName : specPath.replace(/\.tla$/, "");
  const isSpecFound = compiled !== undefined || fileSystem.existsSync(specPath);
  const reportMissingFile =
    version === "1.7.4" ? createMissingFilePrinter174(specPath, java) : undefined;
  if (reportMissingFile) {
    if (!isSpecFound && !SANY_174_STANDARD_MODULE_NAMES.has(fileName)) {
      reportMissingFile(`${fileName}.tla`);
    }
  } else if (!isSpecFound && !SANY_STANDARD_MODULE_NAMES.has(fileName)) {
    printMissingFile(
      userDirectory,
      isAbsoluteSpec ? `${fileName}.tla` : `./${specName}.tla`,
      libraries,
    );
  }
  const rootSource = compiled?.source;
  if (compiled !== undefined) {
    console.log(`Parsing file ${resolve(compiled.path)}`);
  }
  const sany =
    compiled !== undefined
      ? undefined
      : (await import("../sany/report")).getSanyReport(
          specPath,
          reportMissingFile ? reportMissingModules174(loadModule, reportMissingFile) : loadModule,
          {
            fileName: specName,
            describeFile: createFileDescriber(
              specPath,
              directories,
              java,
              temporary,
              args.metadir,
              version,
            ),
            version,
            rootExtendees: [
              ...getOperatorModules("postcondition"),
              ...(traceSpec?.traceFile === undefined ? [] : ["_TLCTrace"]),
              ...args.invariants.flatMap((invariant) => invariant.modules),
              ...getOperatorModules("constraint"),
              ...getOperatorModules("view").slice(0, 1),
            ],
            suppressedCodes: args.suppressedCodes,
            errorCodes: args.errorCodes,
            onPrint: (text) => process.stdout.write(text),
            onPrintError: (text) => process.stderr.write(text),
          },
        );
  const checkParsedSpec = async (deferredSany: typeof sany): Promise<number | "heap"> => {
    const report = deferredSany === undefined ? await sany?.analyze() : undefined;
    const specification = report?.specification;
    if (report !== undefined && (report.isFailed || specification === undefined)) {
      printCheckProgress(printer, { kind: "parsed" }, timing, directory);
      printParsingFailed();
      printFinished();
      return EXIT_STATUS.specParseError;
    }
    let isSanyPrinted = deferredSany === undefined;
    try {
      const source = rootSource ?? fileSystem.readFileSync(specPath, "utf8");
      const compiledHeader =
        compiled === undefined
          ? null
          : /^-{4,} MODULE ([A-Za-z0-9_]+) -{4,}\r?\n/.exec(compiled.source);
      const moduleName =
        compiled &&
        (compiledHeader !== null ? compiledHeader[1] : parseModule(compiled.source).name);
      if (moduleName !== undefined && moduleName !== fileName) {
        throw new TlaSanyFatalError(
          `File name '${fileName}' does not match the name '${moduleName}' of the top level module it contains.`,
          undefined,
        );
      }
      const runtimeInvariants =
        specification === undefined
          ? args.invariants.map((invariant) => ({
              name: invariant.expression,
              module: undefined,
              source: undefined,
            }))
          : (await import("./runtime-invariants")).getRuntimeInvariants(
              source,
              specification.root,
              args.invariants,
              (name) =>
                loadModule(name) ??
                getSanyStandardModuleText(name, version) ??
                extractModule(source, name),
              version,
            );
      const getRuntimeInvariantSource = (name: string) =>
        runtimeInvariants.find((invariant) => invariant.module === name)?.source;
      const workerPrograms =
        compiled !== undefined && args.workers > 1
          ? await import("../typescript/spec/worker-program")
          : undefined;
      const getLearnedSpec = (input: CompiledSpec): LearnedSpec => {
        const learnedConfig = readConfig(input.config);
        if (learnedConfig instanceof TlaConfigError) throw learnedConfig;
        const learnInput = input.learnKeys;
        return {
          source: input.source,
          config: learnedConfig,
          loadModule: (name) =>
            getRuntimeInvariantSource(name) ?? input.loadModule(name) ?? loadFile(name),
          preparedModules: input.preparedModules,
          getWorkerProgram: workerPrograms?.encodeWorkerModules(input.preparedModules),
          learnKeys: learnInput && (async (keys) => getLearnedSpec(await learnInput(keys))),
          answerHost: input.answerHost,
        };
      };
      const learnCompiled = compiled?.learnKeys;
      const natives = compiled && (await import("../js-tla-native")).natives;
      const options: CheckOptions & CliSettings = {
        learnKeys: learnCompiled && (async (keys) => getLearnedSpec(await learnCompiled(keys))),
        answerHost: compiled?.answerHost,
        workers: args.workers,
        getWorkerProgram: compiled && workerPrograms?.encodeWorkerModules(compiled.preparedModules),
        livenessCheck: args.livenessCheck,
        seed: args.seed,
        fingerprintPolynomial: args.fingerprintIndex,
        maxSetSize: args.maxSetSize,
        preparedModules: compiled?.preparedModules,
        natives,
        isLazyValueExpanded: args.isLazyValueExpanded,
        isViewPrinted: args.isViewPrinted,
        dump,
        isTool: printer.isTool,
        isContinued: args.isContinued,
        moduleOperators: args.moduleOperators,
        traceSpec,
        coverage: args.coverage,
        isSanyReported: true,
        isSanyAccepted:
          report !== undefined ||
          (compiled !== undefined &&
            args.invariants.length === 0 &&
            args.moduleOperators.length === 0),
        parsedSources: sany?.shareModules(),
        onFrontEnd:
          deferredSany &&
          ((hasWarnings) => {
            if (hasWarnings) throw new TlaSyntaxError("SANY's checks report the spec's warnings.");
            if (isSanyPrinted) return;
            isSanyPrinted = true;
            deferredSany.accept();
          }),
        isWarningEnabled: args.isWarningEnabled,
        errorCodes: args.errorCodes,
        version,
        onProgress: (progress) => {
          if (
            held !== undefined &&
            progress.kind === (compiled?.isLowered === true ? "progress" : "initial-states-started")
          ) {
            releaseHeldOutput(held);
          }
          printCheckProgress(printer, progress, timing, directory);
        },
        exportChecks:
          held === undefined || compiled?.exportTables === undefined
            ? undefined
            : {
                tables: compiled.exportTables,
                mark: (index) => markCheckedExport(held, index),
              },
        onPrint:
          counted === undefined
            ? printer.printOutput
            : (text) => {
                if (text.startsWith(`"${counted.frame.SKIPPED_EXPORT}`)) skippedExports += 1;
                printer.printOutput(text);
              },
        source,
        config,
        onPause: () => fileSystem.readSync(0, Buffer.alloc(1)),
        readLine: readStandardInputLine,
        printPrompt: (text, code) =>
          code === undefined ? console.log(text) : printer.print(code, MESSAGE_LEVEL.none, text),
        hasUserFile: args.userFile !== undefined,
        systemProperties: java.systemProperties,
        environmentVariables: new Map(
          Object.entries(process.env).flatMap((entry): [string, string][] =>
            entry[1] === undefined ? [] : [[entry[0], entry[1]]],
          ),
        ),
        runtimeInvariants: runtimeInvariants.map((invariant) => ({
          name: invariant.name,
          module: invariant.module,
        })),
        loadModule: (name) => getRuntimeInvariantSource(name) ?? loadModule(name),
        overriddenModules: java.overriddenModules,
        loadClass: (name) => {
          const classPath = getClassPath(directory, name);
          return fileSystem.existsSync(classPath) ? fileSystem.readFileSync(classPath) : undefined;
        },
        readFile: readJavaFile,
        writeFile: writeJavaFile,
        makeDirectory: makeJavaDirectory,
      };
      const writeTraceExplorationSpec = (text: string | undefined) => {
        if (!traceSpec || text === undefined) return;
        const path = resolveJavaPath(traceSpec.directory, `${traceSpec.module}.tla`);
        makeJavaDirectory(traceSpec.directory);
        const failure = (() => {
          try {
            writeJavaFile(path, text);
            return undefined;
          } catch (error) {
            if (!(error instanceof TlaEvaluationError)) throw error;
            return error;
          }
        })();
        printer.print(
          failure ? MESSAGE_CODE.traceSpecFailed : MESSAGE_CODE.traceSpecWritten,
          MESSAGE_LEVEL.none,
          failure
            ? `Failed to generate trace exploration spec; error message: ${failure.message}`
            : `Trace exploration spec path: ${path}`,
        );
      };
      // Deviation from TLC: its recorder appends every trace it prints to one trace spec, as under -continue or after a simulation error, which is no behavior of the spec, so tla-ts writes the last trace's.
      let recordedTraceSpec: string | undefined;
      let loweredStop: string | undefined;
      if (args.mode !== "model-check") {
        const status = (await import("../simulate")).simulate({
          ...options,
          traceDepth: args.traceDepth,
          traceCount: args.traceCount,
          aril: args.aril,
          isGenerating: args.mode === "generate",
          scheduler: args.scheduler,
          isDiffTrace: args.isDiffTrace,
          actionStatistics: args.actionStatistics,
          behaviorFile: args.behaviorFile,
          shownNames: compiled?.shownNames,
          onSimulation: (output) => {
            if (output.kind === "message" && isLoweredStop?.(output.message) === true) {
              loweredStop = output.message;
            }
            if (output.kind === "trace-spec") recordedTraceSpec = output.text;
            else printSimulation(printer, output, timing.startTime);
          },
        });
        if (dropLoweredRun(loweredStop)) return "heap";
        printFinished();
        writeTraceExplorationSpec(recordedTraceSpec);
        return status;
      }
      if (args.dfidDepth !== undefined) {
        const status = (await import("../dfid")).checkDepthFirst({
          ...options,
          maxDepth: args.dfidDepth,
          isDiffTrace: args.isDiffTrace,
          shownNames: compiled?.shownNames,
          onOutput: (output) => {
            if (output.kind === "message" && isLoweredStop?.(output.message) === true) {
              loweredStop = output.message;
            }
            const exportLines = output.kind === "success" ? getExportLinesOfRun() : undefined;
            if (output.kind === "trace-spec") recordedTraceSpec = output.text;
            else if (exportLines?.uncalled !== undefined) console.log(exportLines.uncalled);
            else printDepthFirst(printer, output, timing.startTime);
            if (exportLines?.skipped !== undefined) console.log(exportLines.skipped);
          },
        });
        if (dropLoweredRun(loweredStop)) return "heap";
        printFinished();
        writeTraceExplorationSpec(recordedTraceSpec);
        return status === EXIT_STATUS.success && getExportLinesOfRun()?.uncalled !== undefined
          ? EXIT_STATUS.specEvaluationFailure
          : status;
      }
      // V8's TurboFan compiles the checker's generated functions at a cost that a short search never repays.
      setFlagsFromString("--turbo-filter=-*");
      // V8's Sparkplug repays its cost on workers, which each warm up their own copy of the generated functions.
      if (args.workers > 1) setFlagsFromString("--sparkplug");
      const callGraph =
        compiled?.serviceVariables &&
        (await import("../typescript/spec/linearize")).createCallGraph(compiled.serviceVariables);
      const checked = await check({
        ...options,
        stateGraph: callGraph?.stateGraph,
        onLongSearch: optimizeEverywhere,
      }).finally(optimizeEverywhere);
      const result = callGraph?.getResult(checked) ?? checked;
      if (compiled !== undefined && result.failure?.message === STACK_OVERFLOW_MESSAGE) {
        throw new TlaStackLimitError(CHECK_STACK_MB, result.depth);
      }
      const stopMessage = result.failure?.message ?? result.violation?.message;
      if (dropLoweredRun(stopMessage)) return "heap";
      const nodeExit = result.failure && getScriptExit(result.failure.message);
      if (nodeExit !== undefined) return nodeExit;
      const exportLines = result.status === "success" ? getExportLinesOfRun() : undefined;
      if (exportLines?.uncalled !== undefined) {
        console.log(exportLines.uncalled);
        printFinished();
        return EXIT_STATUS.specEvaluationFailure;
      }
      const getShownName = (name: string) => compiled?.shownNames?.get(name) ?? name;
      const showViolation = (violation: Violation | undefined) =>
        violation && {
          ...violation,
          name: getShownName(violation.name),
          properties: violation.properties?.map(getShownName),
        };
      printResult(
        {
          ...result,
          violation: showViolation(result.violation),
          additionalViolation: showViolation(result.additionalViolation),
        },
        printer,
        timing,
      );
      if (exportLines?.skipped !== undefined) console.log(exportLines.skipped);
      printFinished();
      writeTraceExplorationSpec(result.traceSpec);
      return !result.violation?.hasReportedThrow &&
        stopMessage !== undefined &&
        isLimitStop?.(stopMessage) === true
        ? EXIT_STATUS.specEvaluationFailure
        : (result.failure?.exitCode ?? EXIT_CODES[result.status]);
    } catch (innerError) {
      if (!isSanyPrinted) return checkParsedSpec(undefined);
      const error = isStackOverflow(innerError)
        ? createStackOverflowError()
        : innerError instanceof TlaOutOfMemoryError
          ? setExitCode(new TlaEvaluationError(OUT_OF_MEMORY_MESSAGE), EXIT_STATUS.error)
          : innerError;
      if (!(error instanceof TlaError)) throw error;
      const nodeExit = getScriptExit(error.message);
      if (nodeExit !== undefined) return nodeExit;
      if (error instanceof TlaSyntaxError) console.log(formatSanyErrors(error, fileName));
      if (!timing.isParsed) printCheckProgress(printer, { kind: "parsed" }, timing, directory);
      return printFailure(error);
    }
  };
  return checkParsedSpec(
    sany?.isAcceptable === true && args.invariants.length === 0 ? sany : undefined,
  );
};

const optimizeEverywhere = () => setFlagsFromString("--sparkplug --turbo-filter=*");

const readStandardInputLine = () => {
  const bytes: number[] = [];
  const byte = Buffer.alloc(1);
  let isRead = false;
  while (fileSystem.readSync(0, byte) === 1) {
    isRead = true;
    if (byte[0] === 0x0a) break;
    bytes.push(byte[0]);
  }
  return isRead ? Buffer.from(bytes).toString().replace(/\r$/, "") : undefined;
};

const formatSanyErrors = (error: TlaSyntaxError, specName: string) => {
  const isFatal = error instanceof TlaSanyFatalError;
  if (!isFatal && !error.failure)
    return `Semantic errors:\n\n*** Errors: 1\n\n${error.message}\n\n`;
  const report = !isFatal
    ? `In module ${specName}\n\nCould not parse module ${specName} from file ${specName}.tla`
    : error.location === undefined
      ? `Unknown location\n\n${error.message}`
      : `In module ${error.location}\n\n${error.message}`;
  const parseError = error.failure ? `***Parse Error***\n${error.message}\n\n` : "";
  return `${parseError}\nFatal errors while parsing TLA+ spec in file ${specName}\n\n${report}\n*** Errors: 1\n\n${report}\n\n\n`;
};

export const checkSpecs = async (args: string[], java: JavaProperties) => {
  const version = java.tlcVersion ?? "master";
  const parsed = parseTlcArguments(args);
  if (parsed === "usage") {
    console.log((await import("./tlc-usage")).getTlcUsage());
    return 1;
  }
  if ("error" in parsed) {
    if (parsed.kind === "uncaught") {
      console.error(`Exception in thread "main" ${parsed.error}`);
      return 1;
    }
    return printCommandLineError(parsed.isTool, version, parsed.error);
  }
  const dump = parsed.dump && getStateDump(parsed.dump, parsed.isDiffTrace);
  if (dump?.path.startsWith("${metadir}")) {
    dump.path = dump.path.replaceAll("${metadir}", createMetadir(parsed));
  }
  const dumpPath = dump?.path;
  if (dumpPath !== undefined) {
    try {
      fileSystem.writeFileSync(dumpPath, dump?.dot ? getDotHeader(dump, version) : "");
    } catch (error) {
      if (getErrorCode(error) === undefined) throw error;
      console.log(`Error: Unable to write to file ${dumpPath}`);
      return printCommandLineError(
        parsed.isTool,
        version,
        `Error: Given file name ${dumpPath} for dumping states invalid.`,
      );
    }
  }
  const isConfigured = parsed.configPath !== undefined;
  if (isConfigured && parsed.specs.length > 1) {
    return printCommandLineError(
      parsed.isTool,
      version,
      `Error: more than one input files: ${parsed.specs[0].replace(/\.tla$/, "")} and ${parsed.specs[1]}`,
    );
  }
  const isService = (path: string) =>
    !isProgramPath(path) &&
    !path.endsWith(".tla") &&
    !fileSystem.existsSync(`${path}.tla`) &&
    fileSystem.existsSync(path) &&
    fileSystem.statSync(path).isDirectory();
  const isProgram = (path: string) => isProgramPath(path) || isService(path);
  const inputs = getInputPaths(parsed.specs);
  const specPaths = inputs
    .map((input) => ({
      ...input,
      path:
        input.isGlobbed || /\.(tla|cfg)$/.test(input.path) || isProgram(input.path)
          ? input.path.replace(/\.cfg$/, ".tla")
          : `${input.path}.tla`,
    }))
    .filter(
      (input) =>
        isProgram(input.path) ||
        (input.path.endsWith(".tla") &&
          (!input.isGlobbed ||
            isConfigured ||
            fileSystem.existsSync(input.path.replace(/\.tla$/, ".cfg")))),
    )
    .map((input) => input.path);
  if (specPaths.length === 0) {
    return printCommandLineError(parsed.isTool, version, "Error: Missing input TLA+ module.");
  }
  if (isConfigured && specPaths.length > 1) {
    console.error("Error: -config applies to one specification, but several were given.");
    return 1;
  }
  const findSpec = (path: string) =>
    fileSystem.existsSync(path) || isAbsolute(path)
      ? path
      : (java.libraries
          .map((directory) => resolveModulePath(directory, path))
          .find(fileSystem.existsSync) ?? path);
  const paths = [...new Set(specPaths.map(findSpec))];
  const held = process.argv.slice(2).some(isProgramArgument) ? getHeldOutput() : undefined;
  // Most of a TypeScript check's code runs a few times, which V8 runs without feedback.
  if (paths.some(isProgram)) setFlagsFromString("--no-lazy-feedback-allocation");
  const exitCodes: number[] = [];
  const userFile = parsed.userFile;
  const shareFiles = async <Result>(programPaths: readonly string[], run: () => Promise<Result>) =>
    programPaths.length > 1 ? (await import("../typescript/program")).shareParsedFiles(run) : run();
  const isShared =
    parsed.isShared &&
    paths.filter(isProgram).length > 1 &&
    (parsed.workers ?? 1) === 1 &&
    parsed.moduleOperators.length + parsed.invariants.length === 0;
  const group = isShared ? getSharedGroup() : undefined;
  if (held !== undefined && (group?.count ?? paths.length) !== 1) releaseHeldOutput(held);
  if (isShared && group === undefined) return checkSharedGroups(process.argv.slice(2), paths);
  const groupPaths =
    group === undefined ? paths : paths.slice(group.first, group.first + group.count);
  const programPaths = groupPaths.filter(isProgram);
  const checkGroup = () =>
    shareFiles(programPaths, async () => {
      for (const [offset, path] of groupPaths.entries()) {
        const index = offset + (group?.first ?? 0);
        if (index > 0) console.log("");
        const printed: string[] = [];
        const printer = createMessagePrinter({
          isTool: parsed.isTool,
          isWarningEnabled: parsed.isWarningEnabled,
          isDiffTrace: parsed.isDiffTrace,
          version,
          suppressedCodes: parsed.suppressedCodes,
          errorCodes: parsed.errorCodes,
          onOutput: (text) => {
            if (parsed.isGithub) printed.push(text);
            if (userFile === undefined) console.log(text);
            else fileSystem.appendFileSync(userFile, `${text}\n`);
          },
        });
        const exitCode = await reportErrors(async () => {
          const isTypeScript = isProgram(path);
          if (paths.length > 1) {
            console.log(
              isTypeScript
                ? `Checking ${basename(path)}`
                : `Checking ${basename(path)} with ${basename(path, ".tla")}.cfg`,
            );
          }
          if (
            isService(path) &&
            (parsed.mode !== "model-check" || parsed.dfidDepth !== undefined)
          ) {
            throw new TlaTypeScriptError(
              "tla-ts can't check a service's calls in simulation or depth-first search: it compares them with the whole state graph",
            );
          }
          const checkFile = async (isLowerable: boolean): Promise<number> => {
            const compiled = isTypeScript
              ? await (
                  await import("./typescript")
                )[isService(path) ? "compileServiceDirectory" : "compileTypeScriptFile"](path, {
                  setBound: parsed.maxSetSize,
                  isStrict: parsed.isStrictThrows,
                  heldExports: getHeldExports(),
                  isLowerable,
                })
              : undefined;
            if (
              held !== undefined &&
              compiled?.isLowered !== true &&
              (compiled?.exportTables?.size ?? 0) === 0
            ) {
              releaseHeldOutput(held);
            }
            const runtimeNote =
              path === programPaths[0]
                ? (await (await import("../compile")).getJsTlaRuntime()).note
                : undefined;
            if (runtimeNote !== undefined) console.error(runtimeNote);
            for (const note of compiled?.notes ?? []) console.log(note);
            for (const warning of compiled?.warnings ?? []) {
              process.emitWarning(warning.message, { code: warning.code });
            }
            if ((compiled?.warnings ?? []).length > 0) {
              // HACK: Node prints a warning on its next tick, before the program's own output.
              await new Promise((onTick) => process.nextTick(onTick));
            }
            if (parsed.isFramePrinted && compiled?.frame !== undefined) console.log(compiled.frame);
            const status = await checkSpec(
              compiled?.specPath ?? path,
              drawSeeds(
                parsed,
                compiled === undefined
                  ? 1
                  : (await import("./typescript")).getProgramWorkers(compiled),
              ),
              dump,
              java,
              printer,
              held,
              compiled,
            );
            return status === "heap" ? checkFile(false) : status;
          };
          try {
            return await checkFile(true);
          } catch (error) {
            if (!isStackOverflow(error)) throw error;
            throw isTypeScript
              ? new TlaStackLimitError(CHECK_STACK_MB)
              : createStackOverflowError();
          }
        }, printer);
        exitCodes.push(exitCode);
        if (parsed.isGithub) {
          const typescript = await import("./typescript");
          for (const annotation of typescript.getGithubAnnotations(
            { path, printed, exitCode },
            process.cwd(),
          )) {
            console.log(annotation);
          }
        }
        if (held?.kind === "piped") reportFileChecked(exitCode);
      }
      return exitCodes;
    });
  const checked = await checkGroup();
  return checked.find((exitCode) => exitCode !== EXIT_STATUS.success) ?? EXIT_STATUS.success;
};

const createMissingFilePrinter174 = (specPath: string, java: JavaProperties) => {
  const jar = getToolsJar(java);
  const specDirectory = specPath.slice(0, specPath.lastIndexOf("/") + 1);
  const isRelativeToDirectory = !isAbsolute(specPath) && specDirectory !== "";
  const libraries = (isRelativeToDirectory ? [specDirectory] : java.libraries).map(toLibraryPath);
  const lastDirectory =
    libraries.length > 0
      ? libraries[libraries.length - 1]
      : isAbsolute(specPath)
        ? specDirectory
        : "";
  return (fileName: string) => printMissingFile174(`${lastDirectory}${fileName}`, libraries, jar);
};
