import { type LetOwners, type LocalFacts, noteLetOwners, shareNumbers } from "../../dependencies";
import { TlaError, TlaGraphError } from "../../errors";
import { decodeGraph, encodeGraph, type EncodedGraph } from "../../graph-codec";
import { getBuiltBody, getDeferredBodyCheck } from "../../lazy-body";
import { type PlainRecord, replayDefinitionNames } from "../../plain-module";
import type { ModuleTexts, PreparedModule } from "../../tlc/order";
import { type CodeRows, installCodeStore, shareCodeRows } from "./code-store";
import { layOutLazyModule, type ShippedLayout } from "./code-tree";
import type { JsTlaRuntime } from "./prepare";
import { getCodeFacts } from "./program-code";

type WorkerModule =
  | { kind: "runtime"; name: string }
  | { kind: "view"; names: readonly string[]; leaves: readonly string[] }
  | {
      kind: "layout";
      rows: CodeRows;
      parts: readonly (string | number)[];
      shipped: ShippedLayout;
      texts: PreparedModule["texts"];
      cacheKey?: string;
    }
  | { kind: "program" };

interface ProgramModule {
  name: string;
  module: PreparedModule["module"];
  levels: PreparedModule["levels"];
  texts: PreparedModule["texts"];
  hasLetInstances: PreparedModule["hasLetInstances"];
  checkedLiterals: PreparedModule["checkedLiterals"];
  isStoredLiteralsChecked: PreparedModule["isStoredLiteralsChecked"];
}

export interface WorkerProgram {
  modules: WorkerModule[];
  graph: EncodedGraph;
  plain?: PlainRecord;
  localFacts?: LocalFacts;
}

const getWorkerModule = (prepared: PreparedModule): WorkerModule =>
  prepared.view !== undefined
    ? { kind: "view", names: prepared.view.names, leaves: prepared.view.leaves }
    : prepared.layout !== undefined
      ? {
          kind: "layout",
          rows: prepared.layout.rows,
          parts: prepared.layout.parts,
          shipped: prepared.layout.shipped,
          texts: prepared.texts,
          cacheKey: prepared.layout.cacheKey,
        }
      : prepared.facts !== undefined
        ? { kind: "runtime", name: prepared.name }
        : { kind: "program" };

const shareWorkerTexts = (texts: ModuleTexts | undefined): ModuleTexts | undefined => {
  if (texts === undefined) return undefined;
  if (texts.parsedLazy === undefined && texts.stringsLazy === undefined) return texts;
  return {
    parsed: Array.from(texts.parsed),
    strings: Array.from(texts.strings),
    parsedIndex: texts.parsedIndex,
    stringsIndex: texts.stringsIndex,
  };
};

const shareWorkerModule = (workerModule: WorkerModule): WorkerModule =>
  workerModule.kind === "layout"
    ? {
        ...workerModule,
        rows: shareCodeRows(workerModule.rows),
        texts: shareWorkerTexts(workerModule.texts),
        shipped: {
          lines: shareNumbers(Int32Array, workerModule.shipped.lines),
          columns: shareNumbers(Int32Array, workerModule.shipped.columns),
          endColumns: shareNumbers(Int32Array, workerModule.shipped.endColumns),
          trees: shareNumbers(Int32Array, workerModule.shipped.trees),
          recordFields: workerModule.shipped.recordFields,
        },
      }
    : workerModule;

export const encodeWorkerModules = (
  preparedModules: readonly PreparedModule[],
): (() => WorkerProgram) => {
  const modules = preparedModules.map(getWorkerModule);
  const programs = preparedModules.filter((_prepared, index) => modules[index].kind === "program");
  const isDeferred = getDeferredBodyCheck(programs);
  const graph = encodeGraph(
    programs.map((prepared): ProgramModule => ({
      name: prepared.name,
      module: prepared.module,
      levels: prepared.levels,
      texts: prepared.texts,
      hasLetInstances: prepared.hasLetInstances,
      checkedLiterals: prepared.checkedLiterals,
      isStoredLiteralsChecked: prepared.isStoredLiteralsChecked,
    })),
    isDeferred,
  );
  return () => ({ modules: modules.map(shareWorkerModule), graph });
};

const withoutText = (prepared: Omit<PreparedModule, "text" | "tokens">): PreparedModule => ({
  ...prepared,
  get text(): string {
    throw new TlaError("A check's worker doesn't hold its program's text.");
  },
  tokens: [],
});

export const readWorkerProgram = (
  program: WorkerProgram,
  runtime: JsTlaRuntime,
): PreparedModule[] => {
  const programs = decodeGraph(program.graph);
  if (!Array.isArray(programs)) throw new TlaGraphError("A worker's program holds no modules");
  let next = 0;
  return program.modules.map((workerModule) => {
    if (workerModule.kind === "view")
      return runtime.getView(workerModule.names, workerModule.leaves);
    if (workerModule.kind === "layout") {
      installCodeStore(workerModule.rows);
      const letOwners: LetOwners = new WeakMap();
      const laidOut = layOutLazyModule(
        "ProgramCode",
        workerModule.parts,
        workerModule.shipped,
        (definition, names) => {
          if (names >= 0 && program.plain !== undefined) {
            replayDefinitionNames(definition, program.plain, names);
          }
          noteLetOwners(definition, letOwners);
        },
        workerModule.cacheKey,
      );
      for (const definition of laidOut.module.definitions) {
        if (getBuiltBody(definition) !== undefined) noteLetOwners(definition, letOwners);
      }
      return withoutText({
        name: "ProgramCode",
        module: laidOut.module,
        levels: undefined,
        texts: workerModule.texts,
        ...getCodeFacts(workerModule.parts, laidOut.trees),
        plain: program.plain,
        letOwners,
      });
    }
    if (workerModule.kind === "runtime") {
      const prepared =
        runtime.modules.find((module) => module.name === workerModule.name) ??
        runtime.getExtension(workerModule.name);
      if (prepared === undefined) {
        throw new TlaError(`A worker's runtime has no module ${workerModule.name}.`);
      }
      return prepared;
    }
    return withoutText(programs[next++]);
  });
};
