import ts from "@typescript/typescript6";
import { markAcceptedCompiledSpec, type CompiledSpec, type CompileOptions } from "../../compile";
import { isEsModule } from "../context";
import { createLibrary, type Library } from "../program";
import { createMemorySystem, getHostSystem, type ProgramSystem } from "../system";
import { getClockRuns } from "./clock";
import { compileToJsTla, type JsTlaSpec } from "./compile";
import { type ExportCounts, getScriptEntry } from "./frame";
import { foldNames } from "./library";
import { compileModelToJsTla } from "./model";
import type { JsTlaRuntime } from "./prepare";

const SCRIPT_STEPS =
  foldNames(String.raw`ScriptCharacter == [u \in {CharacterUnits[c] : c \in DOMAIN CharacterUnits} |-> CHOOSE c \in DOMAIN CharacterUnits : CharacterUnits[c] = u]
RECURSIVE ScriptText(_)
ScriptText(units) ==
  IF units = <<>> THEN ""
  ELSE IF Head(units) \notin DOMAIN ScriptCharacter THEN Assert(FALSE, "tla-ts can't show a string of a character TLA+ strings lack")
  ELSE ScriptCharacter[Head(units)] \o ScriptText(Tail(units))
ScriptThrownText(r) ==
  LET v == r.c.value
      m == IF IsObject(v) THEN Get(r.s, v, SV("message")) ELSE Ok(r.s, Undefined)
      t == IF ~IsAbrupt(m) /\ IsString(Val(m)) THEN m ELSE ToStr(r.s, v)
  IN IF ~IsAbrupt(t) /\ IsString(Val(t)) THEN ScriptText(Val(t).value) ELSE "a value that isn't a string"
VARIABLE programDone
vars == <<programDone>>
${getClockRuns("ApplyTo(RunProgram, t)")}
Init ==
  /\ \A r \in ClockRuns(<<>>, InitialState) :
       CASE r.c.type # "throw" -> TRUE
         [] r.c.target # Empty /\ r.c.target.kind = "rejection" -> ClockTrace(r.s) /\ Assert(FALSE, "A promise rejected with no handler")
         [] OTHER -> ClockTrace(r.s) /\ Assert(FALSE, ScriptThrownText(r))
  /\ programDone = TRUE
Next == UNCHANGED programDone
Spec == Init /\ [][Next]_vars`);

interface SourceRegion {
  name: string;
  start: number;
  end: number;
  definitions: string[];
}

interface JsTlaCompiled extends CompiledSpec {
  regions: SourceRegion[];
  codeLength: number;
  exportCounts: ExportCounts | undefined;
  exportTables: ReadonlyMap<string, number> | undefined;
  notes: readonly string[];
}

interface ProgramSources {
  library?: Library;
  system?: ProgramSystem;
}

export const compileJsTla = (
  options: CompileOptions,
  runtime: JsTlaRuntime,
  sources: ProgramSources = {},
  heldExports?: ReadonlyMap<number, string>,
): JsTlaCompiled => {
  const library =
    sources.library ??
    (options.libraries === undefined ? undefined : createLibrary(options.libraries));
  const system =
    sources.system ??
    (options.files === undefined && ts.sys !== undefined
      ? getHostSystem()
      : createMemorySystem(options.files ?? new Map(), {
          fileName: options.fileName ?? "spec.ts",
          source: options.source,
        }));
  const fileName = options.fileName ?? "spec.ts";
  const sourceFile = ts.createSourceFile(fileName, options.source, ts.ScriptTarget.ESNext, true);
  const model =
    getScriptEntry(sourceFile) ??
    compileModelToJsTla(options.source, fileName, runtime, { library, system, heldExports });
  const isScriptFile = model.isScript;
  const spec = isScriptFile
    ? compileToJsTla(options.source, fileName, runtime, {
        isModule: !system.isHost || isEsModule(sourceFile),
        model: { steps: SCRIPT_STEPS, entries: [] },
        system,
      })
    : model;
  const getCompiled = (compiled: JsTlaSpec): CompiledSpec => {
    const config = isScriptFile
      ? compiled.config.replace("INIT Init\nNEXT Next", "SPECIFICATION Spec")
      : /^CHECK_DEADLOCK /m.test(compiled.config)
        ? compiled.config
        : `${compiled.config.trimEnd()}\nCHECK_DEADLOCK FALSE\n`;
    markAcceptedCompiledSpec(compiled.preparedModules, compiled.source, config, options);
    return {
      name: compiled.name,
      source: compiled.source,
      // A spec without variables has a next-state action that TLC reads only within a formula.
      config,
      loadModule: compiled.loadModule,
      preparedModules: compiled.preparedModules,
      learnKeys: (keys) => getCompiled(compiled.learnKeys(keys)),
      answerHost: compiled.answerHost,
    };
  };
  return {
    ...getCompiled(spec),
    codeLength: spec.codeLength,
    exportCounts: model.exportCounts,
    exportTables: isScriptFile ? undefined : model.exportTables,
    notes: model.notes,
    regions: spec.regions.flatMap((region) => {
      const declaration = sourceFile.statements.find((statement) =>
        ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.some(
              (declared) =>
                ts.isIdentifier(declared.name) && declared.name.text === region.names[0],
            )
          : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
            statement.name?.text === region.names[0],
      );
      return declaration === undefined
        ? []
        : [
            {
              name: region.names[0],
              start: declaration.getStart(),
              end: declaration.end,
              definitions: region.definitions,
            },
          ];
    }),
  };
};
