import { TlaProofError, TlaSyntaxError, type SyntaxFailure } from "../errors";
import { createAnonymizer } from "./anonymize";
import {
  getAtPrefix,
  getErrorNote,
  getErrorSetting,
  getLocusPosition,
  getLocusStart,
  getLocusPrefix,
  getLocusText,
  warnError,
  type Locus,
  type Warn,
  type Sequent,
} from "./expression";
import { createGenerator, type LineRange, type ModuleSummary } from "./generate";
import { compareNames, flatten, getDependencies, STANDARD_MODULES, type Mule } from "./module";
import { expandInstance, normalize, type Pipeline } from "./normalize";
import { formatObligation, type PrinterOptions } from "./printer";
import { getUnique, type Counter, type Obligation, type ObligationKind } from "./proof";
import { createPragmas, type OldMethod } from "./pragma";
import { createSimplifier } from "./simplify";
import { createModuleConverter } from "./source";
import { tokenize, MODULE_HEADER } from "../lexer";
import { parse } from "../parser";

interface ObligationSource {
  file: string;
  source: string;
}

export interface PrintedObligation {
  id: number;
  locus: Locus | undefined;
  text: string;
  kind: ObligationKind;
  sequent: Sequent;
  method?: OldMethod;
  isEnabledAxiomsSound?: boolean;
}

export interface ModuleObligations {
  name: string;
  location: Locus | undefined;
  obligations: PrintedObligation[];
  summary: ModuleSummary;
}

export const WHOLE_MODULE: LineRange = { start: 0, end: Infinity };

interface ObligationOptions {
  lines?: LineRange;
  onWarning?: Warn;
  printing?: PrinterOptions;
}

export const formatLocus = (locus: Locus | undefined) =>
  locus ? `${locus.startLine}:${locus.startColumn}:${locus.endLine}:${locus.endColumn}` : "";

const catchSyntaxFailure = <Value>(read: () => Value): Value | SyntaxFailure => {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof TlaSyntaxError) || !error.failure) throw error;
    return error.failure;
  }
};

const parseSource = (source: string, file: string) => {
  const tokens = catchSyntaxFailure(() => tokenize(source, true));
  if (!Array.isArray(tokens)) return [tokens];
  const pragmas = createPragmas(file);
  const module = catchSyntaxFailure(() => parse(source, pragmas, tokens));
  if (!("reason" in module)) return { module, pragmas };
  const end = tokens[tokens.length - 1];
  if (!module.isEnd || end.spelling !== "\t") return [module];
  return [
    {
      reason: "Unexpected TAB character. TLAPS does not handle TAB characters in source files.",
      line: end.line,
      column: end.column,
      isEnd: false,
    },
    module,
  ] satisfies SyntaxFailure[];
};

const loadMule = (
  input: ObligationSource,
  counter: Counter,
  isMain: boolean,
  onWarning: Warn,
  errorPrefix: string,
): Mule => {
  if (!MODULE_HEADER.test(input.source)) throw new TlaProofError("No tokens in file");
  const source = input.source.replace(/\r\n?/g, "\n");
  const parsed = parseSource(source, input.file);
  if (Array.isArray(parsed)) {
    for (const failure of parsed) {
      const proof = failure.proof;
      const locus = {
        file: input.file,
        startLine: failure.line,
        startColumn: failure.column,
        endLine: proof?.stop.line ?? failure.line,
        endColumn: proof?.stop.column ?? failure.column + 1,
      };
      if (proof) {
        onWarning(getErrorNote(locus, proof.printed));
        onWarning(getErrorSetting(locus, failure.reason));
        throw new TlaProofError(failure.reason, { failure: proof.exception });
      }
      const text = `${getLocusText(locus)}\n${failure.reason}`;
      onWarning({ text, channel: "stderr" });
      onWarning({ text: `${text}\n`, channel: "toolboxOnly" });
      onWarning(getErrorSetting(locus, `${failure.reason}\n`));
    }
    const message = `Could not parse ${JSON.stringify(input.file)} successfully.`;
    onWarning({ text: `${errorPrefix}Error: ${message}`, channel: "stderr" });
    throw new TlaProofError(message, { failure: "Module.Parser.parse_file" });
  }
  const mule = createModuleConverter(parsed.pragmas, source, counter, isMain)(parsed.module);
  const fileName = input.file.slice(input.file.lastIndexOf("/") + 1);
  const name = fileName.replace(/\.tla$/, "");
  if (mule.name === name) return mule;
  onWarning({
    text: `${getLocusPrefix(mule.location)}Warning: module name ${JSON.stringify(mule.name)} does not match file name ${JSON.stringify(fileName)}.`,
    channel: "toolbox",
  });
  return { ...mule, name };
};

const schedule = (modules: Map<string, Mule>, dependencies: Map<Mule, string[]>) => {
  const seen = new Set<string>();
  const order: Mule[] = [];
  const visit = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const module = modules.get(name);
    if (!module) throw new TlaProofError(`Module "${name}" not found`);
    for (const item of dependencies.get(module) ?? []) visit(item);
    order.push(module);
  };
  for (const item of [...modules.keys()].sort(compareNames)) visit(item);
  return order;
};

const appendProofs = (
  lines: string[],
  kind: "missing" | "omitted",
  loci: Locus[],
  before: number,
) => {
  if (loci.length === 0) return before;
  lines.push(`    ${kind}_proofs_count = ${loci.length}`);
  for (let index = 0; index < loci.length; index++)
    lines.push(`    ${kind}_proof_${before + index + 1} at ${getLocusPosition(loci[index])}`);
  return before + loci.length;
};

export const formatSummary = (result: ModuleObligations) => {
  const summary = result.summary;
  const lines = [
    `---- summary of module ${JSON.stringify(result.name)} ----`,
    `  obligations_count = ${summary.total}`,
  ];
  if (summary.absent.length > 0) lines.push(`  missing_proofs_count = ${summary.absent.length}`);
  if (summary.omitted.length > 0) lines.push(`  omitted_proofs_count = ${summary.omitted.length}`);
  let missing = 0;
  let omitted = 0;
  for (const theorem of summary.theorems) {
    if (theorem.absent.length + theorem.omitted.length === 0) continue;
    const start = theorem.location ? getLocusStart(theorem.location) : "<unknown location>";
    lines.push(`  ---- incomplete proof of theorem at ${start} ----`);
    missing = appendProofs(lines, "missing", theorem.absent, missing);
    omitted = appendProofs(lines, "omitted", theorem.omitted, omitted);
    lines.push("  ====");
  }
  lines.push("====");
  return lines.join("\n");
};

export const getObligations = (
  mains: Iterable<ObligationSource>,
  loadModule: (name: string) => ObligationSource | undefined,
  options: ObligationOptions = {},
): ModuleObligations[] => {
  const lines = options.lines ?? WHOLE_MODULE;
  const onWarning = options.onWarning ?? (() => {});
  const counter = { value: 0 };
  const modules = new Map<string, Mule>(STANDARD_MODULES);
  const inputFiles = new Set<string>();
  for (const main of mains) {
    inputFiles.add(main.file);
    const module = {
      ...loadMule(main, counter, true, onWarning, 'File "<unknown>":\n'),
      isImportant: true,
    };
    modules.set(module.name, module);
  }
  const queue = [...modules.values()].sort((left, right) => compareNames(left.name, right.name));
  const requested = new Map<string, Locus | undefined>();
  const dependencies = new Map<Mule, string[]>();
  for (let index = 0; index < queue.length; index++) {
    const module = queue[index];
    const result = getDependencies(module);
    dependencies.set(module, result.dependencies);
    for (const [name, submodule] of result.submodules) {
      requested.delete(name);
      if (modules.has(name)) continue;
      modules.set(name, submodule);
      dependencies.set(submodule, getDependencies(submodule).dependencies);
    }
    for (const name of result.dependencies) {
      if (modules.has(name) && !STANDARD_MODULES.has(name)) continue;
      const input = loadModule(name);
      if (!input) {
        if (!modules.has(name) && !requested.has(name))
          requested.set(name, result.locations.get(name));
        continue;
      }
      const loaded = loadMule(
        input,
        counter,
        false,
        onWarning,
        getAtPrefix(result.locations.get(name)),
      );
      modules.set(name, loaded);
      queue.push(loaded);
    }
  }
  const missing = [...requested.keys()].sort(compareNames);
  for (const name of missing)
    warnError(onWarning, requested.get(name), `Unknown module ${JSON.stringify(name)}`);
  if (missing.length > 0)
    throw new TlaProofError(`Unknown module ${JSON.stringify(missing[0])}`, {
      failure: "Module.Parser.load_module",
    });
  const pipeline: Pipeline = {
    anonymizer: createAnonymizer(
      () => `_a${getUnique(counter)}`,
      (scope, definition) => expandInstance(pipeline, scope, definition),
      onWarning,
    ),
    simplify: createSimplifier(counter),
    salts: { value: 0 },
    latestModules: new Map(),
    onWarning,
  };
  const order = schedule(modules, dependencies).map((module) =>
    module.isStandard ? module : flatten(modules, module, new Set()),
  );
  const generateModule = createGenerator(inputFiles, lines, onWarning);
  const normalized = new Map(order.map((module) => [module.name, module]));
  return order.flatMap((module): ModuleObligations[] => {
    if (module.isStandard) return [];
    const result = normalize(pipeline, normalized, undefined, module);
    if (!module.isImportant) return [];
    const generated: Obligation[] = [];
    const summary = generateModule([], result, generated);
    const obligations: PrintedObligation[] = [];
    for (let index = 0; index < generated.length; index++) {
      const obligation = generated[index];
      if (obligation === "Skipped") continue;
      let text = obligation.kind.kind === "Error" ? obligation.kind.message : undefined;
      const printing = options.printing;
      obligations.push({
        id: index + 1,
        locus: obligation.location,
        get text() {
          return (text ??= `${formatObligation(obligation.sequent, printing)}\n`);
        },
        kind: obligation.kind,
        sequent: obligation.sequent,
        method: obligation.method,
        isEnabledAxiomsSound: obligation.isEnabledAxiomsSound,
      });
    }
    return [{ name: module.name, location: module.location, obligations, summary }];
  });
};
