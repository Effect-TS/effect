import type { Node, SourceFile, ThrowStatement } from "@typescript/typescript6";
import { fileSystem } from "../file-system";
import { getPresent } from "../get-present";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";
import {
  EXIT_STATUS,
  MODULE_UNCAUGHT_LOCATION,
  TRACE_UNCAUGHT_HINT,
  UNCAUGHT_EXCEPTION_EXIT_CODE,
  UNHANDLED_REJECTION_LOCATION,
  UNHANDLED_REJECTION_PREFIX,
  UNHANDLED_REJECTION_SUFFIX,
  UNSETTLED_AWAIT_EXIT_CODE,
  UNSETTLED_AWAIT_WARNING,
} from "../exit-codes";
import { getJsTlaRuntime, type CompiledSpec } from "../compile";
import {
  TlaCommonJsLoadError,
  TlaLinkError,
  TlaStrippingError,
  TlaTypeScriptError,
  type TypelessModule,
} from "../errors";
import { getClockRuns } from "../typescript/spec/clock";
import { isProgramPath } from "./shared";
import { foldNames } from "../typescript/spec/library";
import { printCode } from "../typescript/spec/code-tree";
import { CHARACTERS, getEncodedUnits, getUnitsOf, isTlaString } from "../typescript/spec/units";
import { CANONICAL_MODULE } from "../typescript/spec/canonical";
import { NATIVE_MODULE } from "../typescript/spec/native-module";
import { ROOT } from "../typescript/spec/prepare-fast";
import { layOutDeferredProgramCode, layOutLazyProgramCode } from "../typescript/spec/program-code";
import { createCachedHostAnswer } from "../typescript/spec/host-answer";
import {
  hashString,
  isDiskUnitCacheEnabled,
  loadCompiledEntryImage,
  loadCompiledProgramImage,
  saveCompiledEntryImage,
  UNIT_FORMAT_VERSION,
  type CompiledEntryImage,
  type EntryReadFile,
} from "../typescript/spec/module-unit";
import {
  getHostProcessKeyFromHost,
  getLiveHostNavigator,
  getLiveHostProcess,
  patchProgramHostProcess,
} from "../typescript/host-env";
import type { Value } from "../values";
import type { ProgramFile } from "../typescript/spec/specialize";
import type { ProgramSystem } from "../typescript/system";
import type { ExportCounts } from "../typescript/spec/frame";
import type { ServiceVariables } from "../typescript/spec/linearize";

interface NodeWarning {
  message: string;
  code: string | undefined;
}

export interface CompiledInput extends Omit<CompiledSpec, "name"> {
  path: string;
  specPath: string;
  isScript: boolean;
  notes: string[];
  warnings?: readonly NodeWarning[];
  exportCounts?: ExportCounts;
  frame?: string;
  exportTables?: ReadonlyMap<string, number>;
  shownNames?: ReadonlyMap<string, string>;
  isLowered?: boolean;
  serviceVariables?: ServiceVariables;
}

// The escapes of a TLA+ string literal, which TLC reads and prints.
const TLA_ESCAPES = new Map([
  ['"', '\\"'],
  ["\\", "\\\\"],
  ["\n", "\\n"],
  ["\t", "\\t"],
  ["\f", "\\f"],
  ["\r", "\\r"],
]);

const TLC_ESCAPES = new Map([...TLA_ESCAPES].map((entry) => [entry[1][1], entry[0]]));

const isNodeCharacter = (point: number) =>
  CHARACTERS.has(point) || (point > 159 && (point < 0xd800 || point > 0xdfff));

const isNodeText = (text: string) => {
  for (const character of text) {
    if (!isNodeCharacter(getPresent(character.codePointAt(0)))) return false;
  }
  return true;
};

const getTlaString = (text: string) =>
  `"${text.replace(/["\\\n\t\f\r]/g, (character) => TLA_ESCAPES.get(character) ?? character)}"`;

const MISSING_REQUIRE_PREFIX =
  "tla-ts can't print Node's CommonJS error without its loader frames\n";

const hasNodeFlags = () =>
  Boolean(process.env.NODE_OPTIONS) ||
  process.execArgv.some((argument) => !/^--(?:stack-size|max-old-space-size)=\d+$/.test(argument));

const getMissingRequireText = (text: string) => {
  if (hasNodeFlags()) return undefined;
  const separator = text.indexOf("\n\n");
  const [position, request, ...requireStack] = (
    separator === -1 ? text : text.slice(0, separator)
  ).split("\n");
  const location = separator === -1 ? undefined : text.slice(separator + 2);
  if (!/^\d+:\d+$/.test(position) || !request || requireStack.length === 0) return undefined;

  const directory = fileSystem.mkdtempSync(
    join(fileSystem.realpathSync(tmpdir()), "tla-ts-require-"),
  );
  const entry = join(directory, "entry.cjs");
  try {
    fileSystem.writeFileSync(entry, 'require("./missing.cjs");\n', { flag: "wx" });
    const reference = process
      .getBuiltinModule("node:child_process")
      .spawnSync(process.execPath, [entry], {
        cwd: directory,
        encoding: "utf8",
      });
    if (reference.status !== 1) return undefined;
    const lines = reference.stderr.split("\n");
    const frames = lines.filter((line) => line.startsWith("    at "));
    const wrapper = frames.at(-2);
    const compile = frames.at(-1);
    if (
      !/^node:internal\/modules\/cjs\/loader:\d+$/.test(lines[0]) ||
      frames.length !== 10 ||
      wrapper !== `    at Object.<anonymous> (${entry}:1:1)` ||
      !compile?.startsWith("    at Module._compile (node:internal/modules/cjs/loader:")
    ) {
      return undefined;
    }
    const error = new Error(
      `Cannot find module '${request}'\nRequire stack:\n${requireStack.map((path) => `- ${path}`).join("\n")}`,
    );
    Object.defineProperty(error, "stack", {
      value: [
        `Error: ${error.message}`,
        ...frames.slice(0, -2),
        `    at Object.<anonymous> (${requireStack[0]}:${position})`,
        compile.replace(/ \{$/, ""),
      ].join("\n"),
      configurable: true,
      writable: true,
    });
    Object.assign(error, { code: "MODULE_NOT_FOUND", requireStack });
    const inspect = process.getBuiltinModule("node:util").inspect;
    return `${location ?? lines.slice(0, 3).join("\n")}\n\n${inspect(error, {
      colors: false,
      customInspect: false,
      depth: Math.max(inspect.defaultOptions.depth ?? 2, 5),
    })}\n\nNode.js ${process.version}\n`;
  } finally {
    fileSystem.rmSync(directory, { recursive: true, force: true });
  }
};

const getTlcText = (text: string) =>
  text.replace(/\\(.)/g, (_value, character: string) => TLC_ESCAPES.get(character) ?? character);

const getAssertText = (message: string) => {
  const quoted = message
    .split('The first argument of Assert evaluated to FALSE; the second argument was:\n"')
    .at(1);
  return quoted === undefined ? undefined : getTlcText(quoted.slice(0, -1));
};

const VIOLATION =
  /^\[ ?function \|-> "((?:[^"\\]|\\.)*)", arguments \|-> (.*), at \|-> "((?:[^"\\]|\\.)*):(\d+)" ?\]$/;

const QUOTED = /^"((?:[^"\\]|\\.)*)"$/;

const getGithubData = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

const getGithubProperty = (text: string) =>
  getGithubData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

interface CheckedFile {
  path: string;
  printed: readonly string[];
  exitCode: number;
}

export const getGithubAnnotations = (checked: CheckedFile, directory: string) => {
  const failures = checked.printed.flatMap((line, index) => {
    const violation = VIOLATION.exec(
      line.replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_value, quoted?: string) => quoted ?? " "),
    );
    const message = index === 0 ? null : QUOTED.exec(checked.printed[index - 1]);
    if (violation === null || message === null) return [];
    const name = getTlcText(violation[1]);
    const file = relative(directory, resolve(directory, getTlcText(violation[3])));
    return [
      `::error file=${getGithubProperty(file)},line=${violation[4]},title=${getGithubProperty(`tla-ts: ${name}`)}::${getGithubData(`${getTlcText(message[1])}\nArguments: ${violation[2]}`)}`,
    ];
  });
  return failures.length > 0 || checked.exitCode === EXIT_STATUS.success
    ? failures
    : [
        `::error file=${getGithubProperty(relative(directory, resolve(directory, checked.path)))},title=tla-ts::tla-ts stops with exit status ${checked.exitCode}. The job log has its output.`,
      ];
};

export const isLimitStop = (message: string) =>
  getAssertText(message)?.startsWith("tla-ts can't ") === true;

export const isLoweredStop = (message: string) => {
  const text = getAssertText(message);
  return (
    text !== undefined &&
    text.startsWith("tla-ts can't keep ") &&
    text.endsWith(" in a model's lowered state yet")
  );
};

export const getNodeExit = (message: string) => {
  const text = getAssertText(message);
  if (text === undefined) return undefined;
  if (text.startsWith(MISSING_REQUIRE_PREFIX)) {
    const stderr = getMissingRequireText(text.slice(MISSING_REQUIRE_PREFIX.length));
    return stderr === undefined ? undefined : { code: UNCAUGHT_EXCEPTION_EXIT_CODE, stderr };
  }
  const exited = /^the program exits with code (\d+)$/.exec(text);
  if (exited !== null) return { code: Number(exited[1]), stderr: "" };
  if (text.startsWith(UNSETTLED_AWAIT_WARNING)) {
    return { code: UNSETTLED_AWAIT_EXIT_CODE, stderr: `Warning: ${text}\n\n\n\n` };
  }
  const isNodeLocation =
    /^(?:file:\/\/|\/|[A-Za-z]:\\|node:internal\/|<anonymous_script>)[^\n]*:\d+\n/.test(
      text.replace(/^\n/, ""),
    );
  return isNodeLocation
    ? { code: UNCAUGHT_EXCEPTION_EXIT_CODE, stderr: `${text}\n\nNode.js ${process.version}\n` }
    : undefined;
};

const WELL_KNOWN_PROTOTYPES = [
  "Array",
  "ArrayBuffer",
  "Function",
  "Map",
  "Set",
  "Object",
  "TypedArray",
  "RegExp",
  "Date",
  "DataView",
  "Error",
  "AggregateError",
  "RangeError",
  "TypeError",
  "Boolean",
  "Number",
  "String",
  "Promise",
  "WeakMap",
  "WeakSet",
];

interface NodeFile {
  id: number;
  url: string;
  lines: ReadonlyMap<number, string>;
  sites: ReadonlyMap<number, string>;
}

// Node's GetErrorSource cuts its underline at 1020 characters.
const NODE_UNDERLINE_WIDTH = 1020;

const ERROR_TEXT = String.raw`NodeStartsWith(u, p) == Len(u) >= Len(p) /\ SubSeq(u, 1, Len(p)) = p
NodeEndsWith(u, p) == Len(u) >= Len(p) /\ SubSeq(u, Len(u) - Len(p) + 1, Len(u)) = p
NodeIncludes(u, p) == StringIndexOf(u, p, 0) # -1
\* The value of the property k that the object o has or inherits, which no accessor gives, as Get
\* gives it, or Empty where an accessor does.
RECURSIVE NodeDataGet(_, _, _)
NodeDataGet(s, o, k) ==
  IF o = Null THEN Undefined ELSE
  LET d == OrdinaryGetOwnProperty(O(s, o), k) IN
  IF d = Absent THEN NodeDataGet(s, O(s, o).proto, k) ELSE IF IsDataDescriptor(d) THEN d.value ELSE Empty
\* getNodeConstructorName: the name of the first constructor of the prototypes of v, or Empty.
RECURSIVE NodeConstructorName(_, _, _)
NodeConstructorName(s, v, p) ==
  IF p = Null THEN Empty ELSE
  LET known == {k \in {${WELL_KNOWN_PROTOTYPES.map((name) => `<<"${name}Prototype", N("${name}")>>`).join(", ")}} :
                  k[1] \in DOMAIN s.realm /\ SameValue(p, Intrinsic(s, k[1]))}
      d == OrdinaryGetOwnProperty(O(s, p), SV("constructor"))
      f == IF d # Absent /\ IsDataDescriptor(d) /\ IsCallable(s, d.value) THEN d.value ELSE Empty
      name == IF f = Empty THEN Empty ELSE NodeDataGet(s, f, SV("name"))
      instance == IF f = Empty \/ name = Empty \/ ~IsString(name) \/ name.value = <<>> THEN Empty
                  ELSE IF ~SameValue(NodeDataGet(s, f, SymHasInstance), NodeDataGet(s, Intrinsic(s, "FunctionPrototype"), SymHasInstance)) THEN Empty
                  ELSE LET h == OrdinaryHasInstance(s, f, v) IN IF IsAbrupt(h) THEN False ELSE Val(h)
  IN IF known # {} THEN (CHOOSE k \in known : TRUE)[2]
     ELSE IF f # Empty /\ (name = Empty \/ (IsString(name) /\ name.value # <<>> /\ instance = Empty)) THEN Empty
     ELSE IF instance = True THEN name.value
     ELSE NodeConstructorName(s, v, O(s, p).proto)
\* improveStack: the stack with the constructor's name where the error's name ends in Error.
NodeImproveStack(stack, constructor, name, tag) ==
  LET dot == StringLastIndexOf(tag, <<46>>, Len(tag) - 1)
      prefix == IF tag = <<>> THEN constructor
                ELSE IF constructor = (IF dot >= 1 THEN SubSeq(tag, dot + 2, Len(tag)) ELSE tag) THEN tag
                ELSE constructor \o N(" [") \o tag \o N("]")
      len == Len(name)
  IN IF NodeEndsWith(name, N("Error")) /\ NodeStartsWith(stack, name) /\ (Len(stack) = len \/ stack[len + 1] \in {10, 58}) /\ name # prefix
     THEN IF NodeIncludes(prefix, name) THEN prefix \o SubSeq(stack, len + 1, Len(stack))
          ELSE prefix \o N(" [") \o name \o N("]") \o SubSeq(stack, len + 1, Len(stack))
     ELSE stack
\* The stack that Node's inspect reads, but for its frames past the first, or Empty.
NodeErrorStack(s, v) ==
  LET o == O(s, v) IN
  IF "stack" \in DOMAIN o.slots THEN (IF IsString(o.slots.stack) THEN o.slots.stack.value ELSE Empty)
  ELSE IF "trace" \notin DOMAIN o.slots \/ "dropped" \in DOMAIN o.slots.trace THEN Empty ELSE
  LET t == o.slots.trace
      h == IF t.limit < 0 THEN ErrorBuiltin(s, Undefined, "toString", v, <<>>, Undefined) ELSE StackHeader(s, v, t)
  IN IF IsAbrupt(h) THEN Empty
     ELSE IF t.limit < 1 THEN Val(h).value
     ELSE Val(h).value \o (IF WalkFrames(h.s, [t EXCEPT !.limit = 1], t.callers, TraceTop(t), TraceFrames(t, FALSE)).count = 1 THEN N("\n    at ") ELSE <<>>)
NodeIsKeyStart(c) == (c >= 65 /\ c <= 90) \/ (c >= 97 /\ c <= 122) \/ c = 95
NodeIsPlain(u) == Len(u) <= 10000 /\ \A i \in DOMAIN u : u[i] >= 32 /\ u[i] # 39 /\ u[i] # 92 /\ ~(u[i] >= 127 /\ u[i] <= 159) /\ ~(u[i] >= 55296 /\ u[i] <= 57343)
NodeInspectKey(k, d) ==
  CASE ~IsString(k) \/ k = SV("__proto__") \/ ~NodeIsPlain(k.value) -> Empty
    [] d.enumerable = False -> <<91>> \o k.value \o <<93>>
    [] k.value # <<>> /\ NodeIsKeyStart(k.value[1]) /\ (\A i \in DOMAIN k.value : NodeIsKeyStart(k.value[i]) \/ (k.value[i] >= 48 /\ k.value[i] <= 57)) -> k.value
    [] OTHER -> <<39>> \o k.value \o <<39>>
NodeInspectValue(v) ==
  CASE IsString(v) -> IF NodeIsPlain(v.value) THEN <<39>> \o v.value \o <<39>> ELSE Empty
    [] v.type = "number" /\ v.value = NegZero -> N("-0")
    [] v.type = "bigint" -> PrimitiveToUnits(v) \o N("n")
    [] v.type \in {"number", "boolean", "undefined", "null"} -> PrimitiveToUnits(v)
    [] OTHER -> Empty
NodeInspectEntry(k, d) ==
  IF ~IsDataDescriptor(d) \/ NodeInspectKey(k, d) = Empty \/ NodeInspectValue(d.value) = Empty THEN Empty
  ELSE NodeInspectKey(k, d) \o N(": ") \o NodeInspectValue(d.value)
RECURSIVE NodeJoinEntries(_, _)
NodeJoinEntries(entries, separator) ==
  IF Len(entries) = 1 THEN Head(entries) ELSE Head(entries) \o separator \o NodeJoinEntries(Tail(entries), separator)
NodeErrorText(s, v) ==
  LET o == O(s, v)
      own == OrdinaryGetOwnProperty(o, SV("stack"))
  IN IF o.class # "error" \/ ProxyOnChain(s, v) \/ own = Absent \/ IsDataDescriptor(own)
        \/ ~SameValue(own.get, O(s, Intrinsic(s, "ErrorPrototype")).slots.stackGet) THEN Empty ELSE
  LET stack == NodeErrorStack(s, v)
      m == NodeDataGet(s, v, SV("message"))
      n == NodeDataGet(s, v, SV("name"))
      tagged == NodeDataGet(s, v, SymToStringTag)
      ownTag == OrdinaryGetOwnProperty(o, SymToStringTag)
  IN IF stack = Empty \/ stack = <<>> \/ m = Empty \/ n = Empty \/ tagged = Empty
        \/ ~(IsString(m) \/ m = Undefined) \/ ~(IsString(n) \/ n = Undefined) THEN Empty ELSE
  LET message == IF IsString(m) THEN m.value ELSE <<>>
      name == IF IsString(n) THEN n.value ELSE N("Error")
      tag == IF ~IsString(tagged) \/ (ownTag # Absent /\ ownTag.enumerable = True) THEN <<>> ELSE tagged.value
      keys == OwnKeysOf(o)
      isHidden(k) ==
        \/ OrdinaryGetOwnProperty(o, k).enumerable = False
        \/ k = SV("stack")
        \/ (k = SV("message") /\ (~IsString(m) \/ NodeIncludes(stack, message)))
        \/ (k = SV("name") /\ (~IsString(n) \/ NodeIncludes(stack, name)))
      isAppended(k) ==
        LET d == OrdinaryGetOwnProperty(o, k)
        IN d # Absent /\ d.enumerable = False /\ (k # SV("errors") \/ ~IsDataDescriptor(d) \/ IsObject(d.value))
      shown == SelectSeq(keys, LAMBDA k : ~isHidden(k))
               \o SelectSeq(<<SV("cause"), SV("errors"), SV("error"), SV("suppressed")>>, isAppended)
      entries == [i \in DOMAIN shown |-> NodeInspectEntry(shown[i], OrdinaryGetOwnProperty(o, shown[i]))]
      constructor == NodeConstructorName(s, v, v)
  IN IF (\E i \in DOMAIN entries : entries[i] = Empty) \/ constructor = Empty THEN Empty ELSE
  LET improved == NodeImproveStack(stack, constructor, name, tag)
      found == IF message = <<>> THEN -1 ELSE StringIndexOf(improved, message, 0)
      pos == IF found <= 0 THEN 0 ELSE found + Len(message)
      start == StringIndexOf(improved, N("\n    at"), pos)
      base == IF start = -1 THEN <<91>> \o improved \o <<93>> ELSE SubSeq(improved, 1, start)
      line == NodeJoinEntries(entries, N(", "))
  IN base \o CASE entries = <<>> -> <<>>
               [] start = -1 /\ ~NodeIncludes(base, <<10>>) /\ Len(base) + Len(line) + 13 <= 80 -> N(" { ") \o line \o N(" }")
               [] OTHER -> N(" {\n  ") \o NodeJoinEntries(entries, N(",\n  ")) \o N("\n}")
NodeJsonIsLineEnd(units, k) == units[k] \in {10, 8232, 8233} \/ (units[k] = 13 /\ ~(k < Len(units) /\ units[k + 1] = 10))
RECURSIVE NodeJsonLineStart(_, _)
NodeJsonLineStart(units, k) == IF k = 0 \/ NodeJsonIsLineEnd(units, k) THEN k ELSE NodeJsonLineStart(units, k - 1)
RECURSIVE NodeJsonLineEnd(_, _)
NodeJsonLineEnd(units, k) == IF k > Len(units) \/ NodeJsonIsLineEnd(units, k) THEN k - 1 ELSE NodeJsonLineEnd(units, k + 1)
RECURSIVE NodeJsonPad(_, _, _)
NodeJsonPad(line, k, n) ==
  IF n <= 0 \/ k > Len(line) THEN <<>> ELSE
  LET width == CASE line[k] < 128 -> 1
                 [] line[k] < 2048 -> 2
                 [] line[k] \in 55296..56319 /\ k < Len(line) /\ line[k + 1] \in 56320..57343 -> 4
                 [] OTHER -> 3
  IN [i \in 1..(IF width < n THEN width ELSE n) |-> IF line[k] = 9 THEN 9 ELSE 32] \o NodeJsonPad(line, k + (IF width = 4 THEN 2 ELSE 1), n - width)
NodeJsonSource(units, pos) ==
  LET start == NodeJsonLineStart(units, pos)
      lineEnd == NodeJsonLineEnd(units, pos + 1)
      end == IF lineEnd > 0 /\ units[lineEnd] = 13 THEN lineEnd - 1 ELSE lineEnd
      line == IF end <= start THEN <<>> ELSE SubSeq(units, start + 1, end)
      column == pos - start
      size == Len(line) + Cardinality({k \in DOMAIN line : line[k] >= 128}) + Cardinality({k \in DOMAIN line : line[k] >= 2048})
              - 2 * Cardinality({k \in 1..Len(line) - 1 : line[k] \in 55296..56319 /\ line[k + 1] \in 56320..57343})
      isCaret == column < ${NODE_UNDERLINE_WIDTH} /\ (column >= Len(line) \/ line[column + 1] # 0 \/ \E k \in 1..column : line[k] >= 128)
  IN IF NodeIncludes(line, N("node-do-not-add-exception-line")) THEN Empty
     ELSE N("<anonymous_script>:") \o NumToString(NumFromInt(1 + Cardinality({k \in 1..pos : NodeJsonIsLineEnd(units, k)}))) \o <<10>> \o line
          \o (IF column + 1 > size THEN <<>>
              ELSE <<10>> \o NodeJsonPad(line, 1, IF column < ${NODE_UNDERLINE_WIDTH} THEN column ELSE ${NODE_UNDERLINE_WIDTH}) \o (IF isCaret THEN <<94>> ELSE <<>>))
\* Where Node says an error that a promise rejected with, or that an ES module threw, was made: the
\* line of the text that JSON.parse stopped at, or the first frame of its stack, in a line of a file's
\* code that FileLines holds, or Empty.
NodeErrorSource(s, v) ==
  LET o == O(s, v) IN
  IF "json" \in DOMAIN o.slots THEN NodeJsonSource(o.slots.json.units, o.slots.json.pos) ELSE
  IF "trace" \notin DOMAIN o.slots \/ "dropped" \in DOMAIN o.slots.trace \/ o.slots.trace.limit < 1 THEN Empty ELSE
  LET w == WalkFrames(s, [o.slots.trace EXCEPT !.limit = 1], o.slots.trace.callers, TraceTop(o.slots.trace), TraceFrames(o.slots.trace, FALSE)) IN
  IF w.count # 1 \/ w.positions[1] = <<>> \/ PositionFile(w.positions[1]) \notin DOMAIN FileLines
     \/ FileLines[PositionFile(w.positions[1])] = Empty \/ w.positions[1][3] \notin DOMAIN FileLines[PositionFile(w.positions[1])]
     \/ FileLines[PositionFile(w.positions[1])][w.positions[1][3]] = Empty THEN Empty ELSE
  LET f == PositionFile(w.positions[1])
      n == w.positions[1][3]
      line == FileLines[f][n]
      pad == FilePads[f][n]
      column == w.positions[1][4]
      isCut == column > ${NODE_UNDERLINE_WIDTH}
  IN IF column > Len(line) + 1 THEN Empty
     ELSE FileUrls[f] \o <<58>> \o NumToString(NumFromInt(n)) \o <<10>> \o line \o <<10>>
          \o [i \in 1..(IF isCut THEN ${NODE_UNDERLINE_WIDTH} ELSE column - 1) |-> IF pad # Empty THEN pad[i] ELSE IF line[i] = 9 THEN 9 ELSE 32]
          \o (IF isCut THEN <<>> ELSE <<94>>)`;

const getNodeAlphabet = (program: readonly ProgramFile[]) => {
  const points = new Set(CHARACTERS.keys());
  const collect = (text: string) => {
    if (isTlaString(text)) return;
    for (const character of text) {
      const point = getPresent(character.codePointAt(0));
      if (isNodeCharacter(point)) points.add(point);
    }
  };
  for (const file of program) {
    collect(file.json ?? file.sourceFile.text);
    collect(file.path);
  }
  const sorted = [...points].sort((left, right) => left - right);
  const first: number[] = [];
  const last: number[] = [];
  const texts: string[] = [];
  for (let index = 0; index < sorted.length;) {
    let point = sorted[index++];
    first.push(point);
    let text = String.fromCodePoint(point);
    while (sorted[index] === point + 1 && sorted[index] !== 0x10000) {
      point = sorted[index++];
      text += String.fromCodePoint(point);
    }
    last.push(point);
    texts.push(getTlaString(text));
  }
  return `NodeFirst == <<${first.join(", ")}>>
NodeLast == <<${last.join(", ")}>>
NodeCharacters == <<${texts.join(", ")}>>
NodeCharacter(c) ==
  LET run == RunOfUnit(NodeLast, c, 1, Len(NodeLast))
      width == IF c < 65536 THEN 1 ELSE 2
      offset == (c - NodeFirst[run]) * width
  IN IF c < NodeFirst[run] \\/ c > NodeLast[run] THEN Empty
     ELSE SubSeq(NodeCharacters[run], offset + 1, offset + width)`;
};

const getJsTlaScriptSteps = (
  program: readonly ProgramFile[],
  files: readonly NodeFile[],
  unsettledText: string | undefined,
) => {
  const hasMissingRequires = program.some((file) => (file.missingRequires?.size ?? 0) > 0);
  const getLineUnits = (line: string) => printCode(getEncodedUnits(line));
  const stop = getTlaString("tla-ts can't print what Node prints for this uncaught exception");
  const getPad = (line: string) => {
    if (!line.includes("\t")) return "Empty";
    const bytes = Buffer.from(line, "utf8");
    const pad = Array.from({ length: line.length }, (_value, position) =>
      bytes[position] === 9 ? 9 : 32,
    );
    return pad.some((unit, position) => (unit === 9) !== (line.charCodeAt(position) === 9))
      ? `<<${pad.join(", ")}>>`
      : "Empty";
  };
  const getByFile = (text: (file: NodeFile) => string) =>
    files.length === 0
      ? "[key \\in {} |-> Empty]"
      : files.map((file) => `${file.id} :> ${text(file)}`).join(" @@ ");
  const getByLine = (file: NodeFile, text: (line: string) => string) =>
    `<<${Array.from(
      { length: [...file.lines.keys()].reduce((most, number) => Math.max(most, number), 0) },
      (_value, index) => {
        const line = file.lines.get(index + 1);
        return line === undefined ? "Empty" : text(line);
      },
    ).join(", ")}>>`;
  return `VARIABLE programDone
ThrowSiteLocation(site) ==
  CASE ${files.flatMap((file) => [...file.sites].map((entry) => `site = <<${file.id}, ${entry[0]}>> -> ${getTlaString(entry[1])}\n    [] `)).join("")}OTHER -> Empty
FileUrls == ${getByFile((file) => getUnitsOf(file.url))}
FileLines == ${getByFile((file) => getByLine(file, getLineUnits))}
FilePads == ${getByFile((file) => getByLine(file, getPad))}
${getNodeAlphabet(program)}
RECURSIVE NodeTextRange(_, _, _)
NodeTextRange(units, lo, hi) ==
  CASE lo > hi -> ""
    [] lo = hi -> NodeCharacter(CodePointAt(units, lo).cp)
    [] OTHER ->
         LET mid == (lo + hi) \\div 2
             left == NodeTextRange(units, lo, mid)
             right == NodeTextRange(units, mid + CodePointAt(units, mid).count, hi)
         IN IF left = Empty \\/ right = Empty THEN Empty ELSE left \\o right
NodeText(units) == IF units = Empty THEN Empty ELSE NodeTextRange(units, 0, Len(units) - 1)
${foldNames(ERROR_TEXT)}
${
  hasMissingRequires
    ? `RECURSIVE JoinRequireFields(_)
JoinRequireFields(fields) ==
  IF fields = <<>> THEN "" ELSE "\\n" \\o NodeText(Head(fields)) \\o JoinRequireFields(Tail(fields))
${foldNames(`NodeRequireErrorUnchanged(s, v, where) ==
  LET o == O(s, v)
      stack == OrdinaryGetOwnProperty(o, SV("stack"))
      message == OrdinaryGetOwnProperty(o, SV("message"))
      code == OrdinaryGetOwnProperty(o, SV("code"))
      paths == OrdinaryGetOwnProperty(o, SV("requireStack"))
  IN IF o.class # "error" \\/ o.proto # Intrinsic(s, "ErrorPrototype")
        \\/ "stack" \\in DOMAIN o.slots \\/ "trace" \\in DOMAIN o.slots
        \\/ OwnKeysOf(o) # <<SV("stack"), SV("message"), SV("code"), SV("requireStack")>>
        \\/ ~IsAccessorDescriptor(stack)
        \\/ ~IsDataDescriptor(message) \\/ ~IsDataDescriptor(code) \\/ ~IsDataDescriptor(paths) THEN FALSE
     ELSE IF code # DataDesc(SV("MODULE_NOT_FOUND"), TRUE, TRUE, TRUE)
             \\/ stack.get # O(s, Intrinsic(s, "ErrorPrototype")).slots.stackGet
             \\/ message # DataDesc(Str(N("Cannot find module '") \\o where.request \\o <<39, 10>>
                   \\o N("Require stack:") \\o RequireStackText(where.paths)), TRUE, FALSE, TRUE)
             \\/ paths # DataDesc(paths.value, TRUE, TRUE, TRUE) \\/ ~IsObject(paths.value) THEN FALSE
     ELSE LET a == O(s, paths.value)
          IN a.class = "array" /\\ a.proto = Intrinsic(s, "ArrayPrototype")
             /\\ NodeDataGet(s, paths.value, SV("constructor")) = Intrinsic(s, "Array")
             /\\ NodeDataGet(s, paths.value, SymToStringTag) = Undefined
             /\\ Len(OwnKeysOf(a)) = Len(where.paths) + 1
             /\\ OrdinaryGetOwnProperty(a, SV("length")).value = IntV(Len(where.paths))
             /\\ (\\A i \\in DOMAIN where.paths :
                   OrdinaryGetOwnProperty(a, Str(NumToString(NumFromInt(i - 1)))) =
                   DataDesc(Str(where.paths[i]), TRUE, TRUE, TRUE))
NodeMissingRequireText(s, v, where, location) ==
  IF where.site = <<>>
     \\/ NodeDataGet(s, Intrinsic(s, "GlobalObject"), SV("Error")) # Intrinsic(s, "Error")
     \\/ NodeDataGet(s, Intrinsic(s, "Error"), SV("prepareStackTrace")) # Undefined
     \\/ NodeDataGet(s, v, SV("name")) # SV("Error")
     \\/ NodeDataGet(s, v, SV("constructor")) # Intrinsic(s, "Error")
     \\/ NodeDataGet(s, v, SymToStringTag) # Undefined
     \\/ (location # Empty /\\ ~NodeRequireErrorUnchanged(s, v, where)) THEN ${stop}
  ELSE LET data == <<where.request>> \\o where.paths
       IN IF \\E i \\in DOMAIN data : NodeText(data[i]) = Empty \\/ NodeIncludes(data[i], <<10>>)
          THEN ${stop}
          ELSE ${getTlaString(MISSING_REQUIRE_PREFIX)} \\o ToString(where.site[3]) \\o ":" \\o ToString(where.site[4])
               \\o JoinRequireFields(data) \\o (IF location = Empty THEN "" ELSE "\\n\\n" \\o location)`)}`
    : ""
}
NodeUncaughtText(r) ==
  LET where == r.c.target
      v == r.c.value
      text == IF IsObject(v) \\/ IsSymbol(v) THEN Empty ELSE NodeText(PrimitiveToUnits(v))
      errorText == IF IsObject(v) THEN NodeText(NodeErrorText(r.s, v)) ELSE Empty
      source == IF IsObject(v) /\\ (IF where = Empty THEN "engine" \\in DOMAIN O(r.s, v).slots ELSE where.kind \\in {"module", "rejection"})
                THEN NodeText(NodeErrorSource(r.s, v)) ELSE Empty
  IN CASE ${
    hasMissingRequires
      ? `where # Empty /\\ where.kind = "requireNotFound" -> NodeMissingRequireText(r.s, v, where, Empty)
       [] where # Empty /\\ where.kind = "throw" /\\ IsObject(v) /\\ "requireFailure" \\in DOMAIN O(r.s, v).slots
          /\\ ThrowSiteLocation(where.site) # Empty ->
            NodeMissingRequireText(r.s, v, O(r.s, v).slots.requireFailure, ThrowSiteLocation(where.site))
       [] `
      : ""
  }where # Empty /\\ where.kind = "unsettled" -> ${unsettledText === undefined ? stop : getTlaString(unsettledText)}
       [] (where = Empty /\\ source = Empty) \\/ (IsObject(v) /\\ errorText = Empty) \\/ (~IsObject(v) /\\ text = Empty) -> ${stop}
       [] IsObject(v) /\\ source # Empty -> source \\o "\\n\\n" \\o errorText
       [] IsObject(v) /\\ where.kind = "throw" /\\ ThrowSiteLocation(where.site) # Empty -> ThrowSiteLocation(where.site) \\o "\\n\\n" \\o errorText
       [] IsObject(v) -> ${stop}
       [] where.kind = "module" -> ${getTlaString(`\n${MODULE_UNCAUGHT_LOCATION}\n`)} \\o text \\o ${getTlaString(`\n${TRACE_UNCAUGHT_HINT}`)}
       [] where.kind = "rejection" ->
            ${getTlaString(`${UNHANDLED_REJECTION_LOCATION}\n\n${UNHANDLED_REJECTION_PREFIX}"`)} \\o text \\o ${getTlaString(`"${UNHANDLED_REJECTION_SUFFIX}`)}
       [] where.kind = "throw" /\\ ThrowSiteLocation(where.site) # Empty -> "\\n" \\o ThrowSiteLocation(where.site) \\o "\\n" \\o text \\o ${getTlaString(`\n${TRACE_UNCAUGHT_HINT}`)}
       [] OTHER -> ${stop}
${getClockRuns("ApplyTo(RunProgram, t)")}
Init ==
  /\\ \\A r \\in ClockRuns(<<>>, InitialState) :
       IF r.c.type = "throw" THEN ClockTrace(r.s) /\\ Assert(FALSE, NodeUncaughtText(r)) ELSE TRUE
  /\\ programDone = TRUE
Next == UNCHANGED programDone`;
};

const getTypelessWarnings = async (
  path: string,
  text: string,
  modules: readonly TypelessModule[],
  system?: ProgramSystem,
): Promise<NodeWarning[]> => {
  const { getTypelessManifest } = await import("../typescript/spec/resolve");
  const hostSystem = system ?? (await import("../typescript/system")).getHostSystem();
  const realPath = fileSystem.realpathSync(path);
  const manifest = getTypelessManifest(realPath, text, hostSystem);
  return [...(manifest === undefined ? [] : [{ path: realPath, manifest }]), ...modules].map(
    (module) => ({
      message: `Module type of ${pathToFileURL(module.path).href} is not specified and it doesn't parse as CommonJS.\nReparsing as ES module because module syntax was detected. This incurs a performance overhead.\nTo eliminate this warning, add "type": "module" to ${module.manifest}.`,
      code: "MODULE_TYPELESS_PACKAGE_JSON",
    }),
  );
};

interface EntryOptions {
  setBound?: number;
  isStrict?: boolean;
  heldExports?: ReadonlyMap<number, string>;
  isLowerable?: boolean;
}

const isEntryCacheAllowed = (options: EntryOptions) =>
  isDiskUnitCacheEnabled() &&
  !hasNodeFlags() &&
  globalThis.process?.env.TLA_TS_CODE_TREES === undefined &&
  globalThis.process?.env.TLA_TS_RUNTIME_DIFFERENTIAL === undefined &&
  (options.heldExports === undefined || options.heldExports.size === 0);

const computeEntryCacheKey = (resolvedPath: string, options: EntryOptions): string =>
  hashString(
    [
      String(UNIT_FORMAT_VERSION),
      resolvedPath,
      process.cwd(),
      process.execPath,
      process.platform,
      process.arch,
      process.version,
      process.env.NODE_ENV ?? "",
      process.env.TZ ?? "",
      process.env.LC_ALL ?? "",
      process.env.LC_TIME ?? "",
      process.env.LANG ?? "",
      String(options.setBound ?? ""),
      options.isStrict === true ? "1" : "0",
      options.isLowerable === false ? "0" : "1",
    ].join("\0"),
  );

const listSubdirectories = (dirPath: string): string[] => {
  try {
    const entries = fileSystem.readdirSync(dirPath, { withFileTypes: true });
    const dirs: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.isDirectory()) {
        dirs.push(entry.name);
      } else if (entry.isSymbolicLink()) {
        const stat = fileSystem.statSync(join(dirPath, entry.name), { throwIfNoEntry: false });
        if (stat?.isDirectory()) dirs.push(entry.name);
      }
    }
    dirs.sort();
    return dirs;
  } catch {
    return [];
  }
};

const isDirectoryPresent = (dirPath: string): boolean => {
  try {
    const stat = fileSystem.statSync(dirPath, { throwIfNoEntry: false });
    return stat !== undefined && stat.isDirectory();
  } catch {
    return false;
  }
};

const isFilePresent = (filePath: string): boolean => {
  try {
    const stat = fileSystem.statSync(filePath, { throwIfNoEntry: false });
    return stat !== undefined && stat.isFile();
  } catch {
    return false;
  }
};

const validateEntryImage = (image: CompiledEntryImage, resolvedPath: string): boolean => {
  if (JSON.stringify(getLiveHostNavigator()) !== image.navigatorKey) return false;
  const host = image.hasProcessWord ? getLiveHostProcess() : undefined;
  if (getHostProcessKeyFromHost(host, resolve(resolvedPath)) !== image.hostProcessKey) {
    return false;
  }
  for (let i = 0; i < image.envVars.length; i++) {
    const [name, expected] = image.envVars[i];
    if ((process.env[name] ?? null) !== (expected ?? null)) return false;
  }
  for (let i = 0; i < image.readFiles.length; i++) {
    const entry = image.readFiles[i];
    const stat = fileSystem.statSync(entry.path, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isFile()) return false;
    if (stat.size !== entry.size || stat.mtimeMs !== entry.mtimeMs) {
      try {
        if (hashString(fileSystem.readFileSync(entry.path, "utf8")) !== entry.sha256) return false;
      } catch {
        return false;
      }
    }
  }
  for (let i = 0; i < image.existingFiles.length; i++) {
    if (!isFilePresent(image.existingFiles[i])) return false;
  }
  for (let i = 0; i < image.missingFiles.length; i++) {
    if (isFilePresent(image.missingFiles[i])) return false;
  }
  for (let i = 0; i < image.dirExists.length; i++) {
    const [dirPath, expected] = image.dirExists[i];
    if (isDirectoryPresent(dirPath) !== expected) return false;
  }
  for (let i = 0; i < image.dirListings.length; i++) {
    const [dirPath, expected] = image.dirListings[i];
    const actual = listSubdirectories(dirPath);
    if (actual.length !== expected.length) return false;
    for (let j = 0; j < actual.length; j++) {
      if (actual[j] !== expected[j]) return false;
    }
  }
  for (let i = 0; i < image.realpaths.length; i++) {
    const [rawPath, expected] = image.realpaths[i];
    let actual = rawPath;
    try {
      actual = fileSystem.realpathSync(rawPath);
    } catch {
      // Missing path falls back to rawPath, matching ts.sys.realpath.
    }
    if (actual !== expected) return false;
  }
  return true;
};

interface SystemRecorder {
  readonly system: ProgramSystem;
  hasUncacheableReadDir: boolean;
  recordReadFile: (filePath: string, content: string) => void;
  recordRealpath: (rawPath: string, realPath: string) => void;
  snapshot: (
    extraEnvReads: readonly (readonly [string, string | undefined])[],
  ) =>
    | Pick<
        CompiledEntryImage,
        | "readFiles"
        | "existingFiles"
        | "missingFiles"
        | "dirExists"
        | "dirListings"
        | "realpaths"
        | "envVars"
      >
    | undefined;
}

const createRecordingSystem = (base: ProgramSystem): SystemRecorder => {
  const readFiles = new Map<string, string>();
  const existingFiles = new Set<string>();
  const missingFiles = new Set<string>();
  const dirExists = new Map<string, boolean>();
  const dirListings = new Map<string, string[]>();
  const realpaths = new Map<string, string>();
  const envVars = new Map<string, string | undefined>();
  const recorder: SystemRecorder = {
    hasUncacheableReadDir: false,
    recordReadFile: (filePath, content) => {
      if (!readFiles.has(filePath)) readFiles.set(filePath, content);
      missingFiles.delete(filePath);
    },
    recordRealpath: (rawPath, realPath) => {
      if (!realpaths.has(rawPath)) realpaths.set(rawPath, realPath);
    },
    system: {
      ...base,
      fileExists: (filePath) => {
        const exists = base.fileExists(filePath);
        if (exists) {
          existingFiles.add(filePath);
          missingFiles.delete(filePath);
        } else if (!readFiles.has(filePath) && !existingFiles.has(filePath)) {
          missingFiles.add(filePath);
        }
        return exists;
      },
      directoryExists: (dirPath) => {
        const exists = base.directoryExists(dirPath);
        if (!dirExists.has(dirPath)) dirExists.set(dirPath, exists);
        return exists;
      },
      getDirectories: (dirPath) => {
        const result = base.getDirectories(dirPath);
        if (!dirListings.has(dirPath)) dirListings.set(dirPath, [...result].sort());
        return result;
      },
      readDirectory: (dirPath, extensions, excludes, includes, depth) => {
        recorder.hasUncacheableReadDir = true;
        return base.readDirectory(dirPath, extensions, excludes, includes, depth);
      },
      readFile: (filePath) => {
        const content = base.readFile(filePath);
        if (content !== undefined) {
          if (!readFiles.has(filePath)) readFiles.set(filePath, content);
          missingFiles.delete(filePath);
        } else if (!readFiles.has(filePath) && !existingFiles.has(filePath)) {
          missingFiles.add(filePath);
        }
        return content;
      },
      realpath: (rawPath) => {
        const real = base.realpath(rawPath);
        if (!realpaths.has(rawPath)) realpaths.set(rawPath, real);
        return real;
      },
      getEnvironmentVariable: (name) => {
        const value = base.getEnvironmentVariable(name);
        if (!envVars.has(name)) envVars.set(name, value);
        return value;
      },
    },
    snapshot: (extraEnvReads) => {
      if (recorder.hasUncacheableReadDir) return undefined;
      const recordedReads: EntryReadFile[] = [];
      for (const [filePath, content] of readFiles) {
        const stat = fileSystem.statSync(filePath, { throwIfNoEntry: false });
        if (stat === undefined || !stat.isFile()) return undefined;
        recordedReads.push({
          path: filePath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          sha256: hashString(content),
        });
      }
      const dedupExisting: string[] = [];
      for (const filePath of existingFiles) {
        if (!readFiles.has(filePath)) dedupExisting.push(filePath);
      }
      for (let i = 0; i < extraEnvReads.length; i++) {
        const [name, value] = extraEnvReads[i];
        if (!envVars.has(name)) envVars.set(name, value);
      }
      return {
        readFiles: recordedReads,
        existingFiles: dedupExisting,
        missingFiles: [...missingFiles],
        dirExists: [...dirExists.entries()],
        dirListings: [...dirListings.entries()],
        realpaths: [...realpaths.entries()],
        envVars: [...envVars.entries()].map(([name, value]) => [name, value ?? null] as const),
      };
    },
  };
  return recorder;
};

const tryLoadCachedEntry = async (
  resolvedPath: string,
  options: EntryOptions,
): Promise<CompiledInput | undefined> => {
  if (!isEntryCacheAllowed(options)) return undefined;
  const key = computeEntryCacheKey(resolvedPath, options);
  const image = loadCompiledEntryImage(key);
  if (image === undefined) return undefined;
  if (!validateEntryImage(image, resolvedPath)) return undefined;
  const programImage = loadCompiledProgramImage(image.programImageKey);
  if (programImage === undefined) return undefined;
  for (let i = 0; i < programImage.envReads.length; i++) {
    const [envName, envVal] = programImage.envReads[i];
    if (process.env[envName] !== envVal) return undefined;
  }
  const host = image.hasProcessWord ? getLiveHostProcess() : undefined;
  const runtime = await getJsTlaRuntime();
  let code: ReturnType<typeof layOutLazyProgramCode>;
  if (programImage.lazyHeader !== undefined) {
    const stringParts = programImage.lazyHeader.stringParts;
    const nextStringParts = patchProgramHostProcess(stringParts, host, resolve(resolvedPath));
    let hostProcessPatch: readonly [string, string] | undefined;
    if (nextStringParts !== stringParts) {
      for (let i = 0; i < nextStringParts.length; i++) {
        if (nextStringParts[i] !== stringParts[i]) {
          const oldPart = stringParts[i];
          const newPart = nextStringParts[i];
          if (typeof oldPart === "string" && typeof newPart === "string") {
            hostProcessPatch = [oldPart, newPart];
            programImage.lazyHeader.applyHostProcessPatch(oldPart, newPart);
          }
          break;
        }
      }
    }
    code = layOutDeferredProgramCode(
      programImage.lazyHeader,
      programImage.texts,
      image.programImageKey,
      programImage.stringModuleBytes,
      programImage.treeNameIndex,
      hostProcessPatch,
    );
  } else {
    const nextParts = patchProgramHostProcess(programImage.parts, host, resolve(resolvedPath));
    let hostProcessPatch: readonly [string, string] | undefined;
    if (nextParts !== programImage.parts) {
      for (let i = 0; i < nextParts.length; i++) {
        if (nextParts[i] !== programImage.parts[i]) {
          const oldPart = programImage.parts[i];
          const newPart = nextParts[i];
          if (typeof oldPart === "string" && typeof newPart === "string") {
            hostProcessPatch = [oldPart, newPart];
          }
          break;
        }
      }
    }
    code = layOutLazyProgramCode(
      programImage.rows,
      nextParts,
      programImage.shipped,
      programImage.texts,
      image.programImageKey,
      nextParts === programImage.parts || hostProcessPatch !== undefined
        ? programImage.stringModuleBytes
        : undefined,
      programImage.treeNameIndex,
      hostProcessPatch,
    );
  }
  const view = runtime.getView(programImage.viewNames, programImage.leafNames);
  const preparedModules = [
    ...runtime.modules,
    view,
    code.programCode,
    ...["ESCanonical", ...(image.isLowered ? ["ESNative"] : [])].flatMap(
      (name) => runtime.getExtension(name) ?? [],
    ),
  ];
  const loadModule = (name: string) => {
    if (name === "ESCanonical") return CANONICAL_MODULE;
    if (name === "ESNative" && image.isLowered) return NATIVE_MODULE;
    return code.loadModule(name);
  };
  return {
    path: resolvedPath,
    specPath: join(dirname(resolvedPath), `${image.specName}.tla`),
    source: ROOT,
    config: image.config,
    loadModule,
    preparedModules,
    learnKeys: async (keys: readonly (Value | undefined)[]) => {
      const full = await compileTypeScriptFileUncached(resolvedPath, options);
      return full.learnKeys ? await full.learnKeys(keys) : { ...full, name: image.specName };
    },
    answerHost:
      runtime.realm.getLocale === undefined ? undefined : createCachedHostAnswer(runtime.realm),
    isScript: false,
    notes: [...image.notes],
    warnings: image.warnings,
    exportCounts: image.exportCounts,
    frame: image.frame,
    exportTables: image.exportTables === undefined ? undefined : new Map(image.exportTables),
    shownNames: image.shownNames === undefined ? undefined : new Map(image.shownNames),
    isLowered: image.isLowered,
  };
};

const compileJsTlaEntry = async (
  path: string,
  options: EntryOptions,
  allowSaveEntryCache: boolean,
  releaseParsedFiles: (() => void) | undefined,
): Promise<CompiledInput> => {
  const ts = (await import("@typescript/typescript6")).default;
  const { compileToJsTla, rejectModuleEntry } = await import("../typescript/spec/compile");
  const { getScriptEntry } = await import("../typescript/spec/frame");
  const { getModuleFormat } = await import("../typescript/spec/resolve");
  const baseSystem = (await import("../typescript/system")).getHostSystem();
  const shouldRecord = allowSaveEntryCache && isEntryCacheAllowed(options);
  const recorder = shouldRecord ? createRecordingSystem(baseSystem) : undefined;
  const system = recorder === undefined ? baseSystem : recorder.system;
  const { getCompiledText, parseFile } = await import("../typescript/program");
  const { stripTypes } = await import("../typescript/spec/strip-types");
  const runtime = await getJsTlaRuntime();
  const source = fileSystem.readFileSync(path, "utf8");
  recorder?.recordReadFile(path, source);
  const text = getCompiledText(path, source, system);
  const sourceFile = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  const code = /\.[cm]?ts$/.test(path) ? stripTypes(sourceFile) : text;
  const lines = code.split(/\r\n|[\n\r\u2028\u2029]/);
  const isModule = getModuleFormat(path, text) === "module";
  const realEntryPath = fileSystem.realpathSync(path);
  recorder?.recordRealpath(path, realEntryPath);
  const url =
    isModule || /\.[cm]?ts$/.test(path) ? pathToFileURL(realEntryPath).href : realEntryPath;
  const getLocationIn =
    (fileUrl: string, fileLines: readonly string[], file: SourceFile) => (node: Node) => {
      const start = file.getLineAndCharacterOfPosition(node.getStart());
      const bytes = Buffer.from(fileLines[start.line], "utf8");
      const underline = Array.from(
        { length: Math.min(start.character + 1, NODE_UNDERLINE_WIDTH) },
        (_value, index) => (index === start.character ? "^" : bytes[index] === 9 ? "\t" : " "),
      ).join("");
      const location = `${fileUrl}:${start.line + 1}\n${fileLines[start.line]}\n${underline}`;
      return isNodeText(location) ? location : undefined;
    };
  const getLocation = getLocationIn(url, lines, sourceFile);
  const getNodeFile = (file: ProgramFile, index: number, id: number): NodeFile[] => {
    const isEntry = index === 0;
    if (
      !isEntry &&
      (file.kind === "json" || file.kind === "host" || !fileSystem.existsSync(file.path))
    ) {
      return [];
    }
    const fileText = isEntry
      ? text
      : getCompiledText(file.path, fileSystem.readFileSync(file.path, "utf8"), system);
    const parsed = isEntry ? sourceFile : parseFile(file.path, fileText);
    const fileLines = isEntry
      ? lines
      : (/\.[cm]?ts$/.test(file.path) ? stripTypes(parsed) : fileText).split(
          /\r\n|[\n\r\u2028\u2029]/,
        );
    const fileUrl = isEntry
      ? url
      : file.kind === "module" || /\.[cm]?ts$/.test(file.path)
        ? pathToFileURL(fileSystem.realpathSync(file.path)).href
        : fileSystem.realpathSync(file.path);
    const throws: ThrowStatement[] = [];
    const collect = (node: Node): void => {
      if (ts.isThrowStatement(node)) throws.push(node);
      ts.forEachChild(node, collect);
    };
    collect(parsed);
    const getFileLocation = getLocationIn(fileUrl, fileLines, parsed);
    return [
      {
        id,
        url: fileUrl,
        lines: new Map(
          fileLines.flatMap((line, position) =>
            isEntry || line.includes("Error") ? [[position + 1, line] as const] : [],
          ),
        ),
        sites: new Map(
          (isEntry ? isModule : file.kind === "module")
            ? []
            : throws.flatMap((statement, position) => {
                const location = getFileLocation(statement);
                return location === undefined ? [] : [[position + 1, location] as const];
              }),
        ),
      },
    ];
  };
  const awaits: Node[] = [];
  const collectAwaits = (node: Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (
      ts.isAwaitExpression(node) ||
      (ts.isForOfStatement(node) && node.awaitModifier !== undefined) ||
      (ts.isVariableDeclarationList(node) &&
        (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing)
    ) {
      awaits.push(node);
    }
    ts.forEachChild(node, collectAwaits);
  };
  collectAwaits(sourceFile);
  const awaited = awaits.length === 1 ? getLocation(awaits[0]) : undefined;
  const unsettledText = awaited === undefined ? undefined : `${UNSETTLED_AWAIT_WARNING}${awaited}`;
  const script = getScriptEntry(sourceFile);
  if (script === undefined) rejectModuleEntry(source, path, system, text);
  const model =
    script ??
    (await import("../typescript/spec/model")).compileModelToJsTla(source, path, runtime, {
      ...options,
      system,
      releaseParsedFiles,
      compiledText: text,
    });
  const spec = model.isScript
    ? compileToJsTla(source, path, runtime, {
        isModule: true,
        model: {
          steps: (files, fileIds) =>
            getJsTlaScriptSteps(
              files,
              files.flatMap((file, index) => getNodeFile(file, index, fileIds[index])),
              unsettledText,
            ),
          entries: [],
        },
        system,
      })
    : model;
  const warnings = await getTypelessWarnings(path, text, spec.typelessModules, system);
  if (recorder !== undefined && !model.isScript && spec.entryCache !== undefined) {
    const deps = recorder.snapshot(spec.entryCache.envReads);
    if (deps !== undefined) {
      saveCompiledEntryImage(computeEntryCacheKey(path, options), {
        version: UNIT_FORMAT_VERSION,
        programImageKey: spec.entryCache.programImageKey,
        specName: spec.name,
        config: spec.config,
        isLowered: model.isLowered,
        hasProcessWord: spec.entryCache.hasProcessWord,
        hostProcessKey: spec.entryCache.hostProcessKey,
        navigatorKey: spec.entryCache.navigatorKey,
        notes: model.notes,
        warnings,
        exportCounts: model.exportCounts,
        frame: model.frame,
        exportTables: model.exportTables === undefined ? undefined : [...model.exportTables],
        shownNames: model.shownNames === undefined ? undefined : [...model.shownNames],
        ...deps,
      });
    }
  }
  return {
    path,
    specPath: join(dirname(path), `${spec.name}.tla`),
    source: spec.source,
    config: spec.config,
    loadModule: spec.loadModule,
    preparedModules: spec.preparedModules,
    learnKeys: spec.learnKeys,
    answerHost: spec.answerHost,
    isScript: model.isScript,
    notes: model.notes,
    warnings,
    exportCounts: model.exportCounts,
    frame: model.isScript ? undefined : model.frame,
    exportTables: model.isScript ? undefined : model.exportTables,
    shownNames: model.isScript ? undefined : model.shownNames,
    isLowered: !model.isScript && model.isLowered,
  };
};

// Node's amaro widens a tab to the next multiple of 4 columns and counts these characters as one column.
const isOneColumn = (unit: number) =>
  (unit >= 0x20 && unit < 0x7f) || (unit >= 0xa0 && unit < 0x250 && unit !== 0xad);

const getExpanded = (line: string) => {
  let expanded = "";
  for (const character of line) {
    expanded += character === "\t" ? " ".repeat(4 - (expanded.length % 4)) : character;
  }
  return expanded;
};

const isOneColumnText = (text: string) =>
  [...text].every((character) => character === "\t" || isOneColumn(character.charCodeAt(0)));

const getStrippingSnippet = (text: string, start: number, end: number) => {
  // Node's amaro drops a CRLF line's \r, except on the line after the span.
  const lines = text.split("\n");
  const first = text.slice(0, start).split("\n").length - 1;
  const last = text.slice(0, end).split("\n").length - 1;
  const spanned = lines.slice(first, last + 1).map((line) => line.replace(/\r$/, ""));
  const before = first > 0 ? [lines[first - 1].replace(/\r$/, "")] : [];
  const after = lines[last + 1] ? [lines[last + 1]] : [];
  const column = start - (text.lastIndexOf("\n", start - 1) + 1);
  const isShowable =
    [...before, ...spanned, ...after].every(
      (line) => !line.includes("\t") || isOneColumnText(line.replace(/\r$/, "")),
    ) &&
    (first !== last || isOneColumnText(spanned[0].slice(0, column + end - start)));
  if (!isShowable) return undefined;
  if (first === last) {
    const prefix = getExpanded(spanned[0].slice(0, column)).length;
    const width = getExpanded(spanned[0].slice(0, column + end - start)).length - prefix;
    return [...before, spanned[0], `${" ".repeat(prefix)}${"^".repeat(width)}`, ...after]
      .map(getExpanded)
      .join("\n");
  }
  return [
    ...before.map((line) => `    ${getExpanded(line)}`),
    `  > ${getExpanded(spanned[0])}`,
    ...spanned.slice(1, -1).map((line) => `    ${getExpanded(line)}`),
    `  > ${getExpanded(spanned[spanned.length - 1])}`,
    ...after.map((line) => `    ${getExpanded(line)}`),
  ].join("\n");
};

const compileRejection = async (path: string, error: TlaStrippingError) => {
  const realPath = fileSystem.realpathSync(path);
  if (fileSystem.realpathSync(error.fileName) !== realPath) {
    throw new TlaTypeScriptError(
      `tla-ts can't print Node's report of a module that ${path} loads: ${error.message}`,
    );
  }
  const text = fileSystem.readFileSync(path, "utf8");
  const snippet = /\r(?!\n)|[\u2028\u2029]/.test(text)
    ? undefined
    : getStrippingSnippet(text, error.start, error.end);
  if (snippet === undefined) {
    throw new TlaTypeScriptError(`tla-ts can't print Node's code frame for ${error.message}`);
  }
  const line = text.slice(0, error.start).split("\n").length;
  const location = `${pathToFileURL(realPath).href}:${line}`;
  const message = `${location}\n${snippet}\n\nSyntaxError [${error.code}]: ${error.reason} {\n  code: '${error.code}'\n}`;
  return compileNodeExit(path, message);
};

const compileNodeExit = async (path: string, stderr: string) => {
  const { compileToJsTla } = await import("../typescript/spec/compile");
  const spec = compileToJsTla("", path, await getJsTlaRuntime(), {
    model: {
      steps: `VARIABLE programDone\nInit == Assert(FALSE, ${getTlaString(stderr)}) /\\ programDone = TRUE\nNext == UNCHANGED programDone`,
      entries: [],
    },
  });
  return {
    path,
    specPath: join(dirname(path), `${spec.name}.tla`),
    source: spec.source,
    config: spec.config,
    loadModule: spec.loadModule,
    preparedModules: spec.preparedModules,
    isScript: true,
    notes: [],
  };
};

const LARGE_PROGRAM_DEFINITIONS = 1000;
const PROGRAM_WORKERS = 4;

export const getProgramWorkers = (compiled: CompiledInput) => {
  const code = compiled.preparedModules.find((prepared) => prepared.name === "ProgramCode");
  const heaps = Math.floor(totalmem() / getHeapStatistics().heap_size_limit) - 1;
  return (code?.module.definitions.length ?? 0) >= LARGE_PROGRAM_DEFINITIONS
    ? Math.max(1, Math.min(PROGRAM_WORKERS, availableParallelism(), heaps))
    : 1;
};

const compileLinkFailure = async (path: string, error: TlaLinkError) => {
  const { getCompiledText } = await import("../typescript/program");
  const warnings = await getTypelessWarnings(
    path,
    getCompiledText(path, fileSystem.readFileSync(path, "utf8")),
    error.typelessModules,
  );
  return { ...(await compileNodeExit(path, error.stderr)), warnings };
};

const compileCommonJsLoadFailure = async (path: string, error: TlaCommonJsLoadError) => {
  const ts = (await import("@typescript/typescript6")).default;
  const { getCompiledText } = await import("../typescript/program");
  const { stripTypes } = await import("../typescript/spec/strip-types");
  const { getCommonJsErrorSource } = await import("../typescript/early-errors");
  const realPath = fileSystem.realpathSync(path);
  const text = getCompiledText(path, fileSystem.readFileSync(path, "utf8"));
  const source = getCommonJsErrorSource(
    realPath,
    /\.[cm]?ts$/.test(path)
      ? stripTypes(ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true))
      : text,
  );
  if (source === undefined || !isNodeText(source)) throw error;
  return {
    ...(await compileNodeExit(path, source)),
    warnings: [
      {
        message: `Failed to load the ES module: ${realPath}. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.`,
        code: undefined,
      },
    ],
  };
};

const compileTypeScriptFileUncached = (
  resolvedPath: string,
  options: EntryOptions,
  allowSaveEntryCache = false,
): Promise<CompiledInput> =>
  import("../typescript/program").then((program) =>
    program
      .shareParsedFiles((releaseParsedFiles) =>
        compileJsTlaEntry(resolvedPath, options, allowSaveEntryCache, releaseParsedFiles),
      )
      .catch((error: unknown) =>
        error instanceof TlaStrippingError
          ? compileRejection(resolvedPath, error)
          : error instanceof TlaLinkError && isNodeText(error.stderr)
            ? compileLinkFailure(resolvedPath, error)
            : error instanceof TlaCommonJsLoadError
              ? compileCommonJsLoadFailure(resolvedPath, error)
              : Promise.reject(error),
      ),
  );

export const compileTypeScriptFile = async (
  path: string,
  options: EntryOptions = {},
): Promise<CompiledInput> => {
  if (!fileSystem.existsSync(path)) throw new TlaTypeScriptError(`Can't read ${path}`);
  const realPath = fileSystem.realpathSync(path);
  const resolvedPath = realPath === resolve(path) ? path : realPath;
  const cached = await tryLoadCachedEntry(resolvedPath, options);
  if (cached !== undefined) return cached;
  return compileTypeScriptFileUncached(resolvedPath, options, true);
};

const SERVICE_ENTRY = "tla-ts-service.ts";

const getServiceEntry = (files: readonly string[]) => {
  const named = new Map<string, string>();
  for (const file of files) {
    const name = file.replace(/\.[^./]+$/, "").replaceAll("/", "_");
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
      throw new TlaTypeScriptError(
        `tla-ts can't name the module ${file} in a service's entry: ${name} isn't an identifier`,
      );
    }
    const other = named.get(name);
    if (other !== undefined) {
      throw new TlaTypeScriptError(
        `tla-ts can't name both ${other} and ${file} ${name} in a service's entry`,
      );
    }
    named.set(name, file);
  }
  return [...named].map((entry) => `export * as ${entry[0]} from "./${entry[1]}";\n`).join("");
};

const getServiceFiles = (directory: string, prefix = ""): string[] =>
  fileSystem
    .readdirSync(join(directory, prefix), { withFileTypes: true })
    .flatMap((entry) =>
      entry.name.startsWith(".") || entry.name === "node_modules"
        ? []
        : entry.isDirectory()
          ? getServiceFiles(directory, `${prefix}${entry.name}/`)
          : isProgramPath(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name)
            ? [`${prefix}${entry.name}`]
            : [],
    );

export const compileServiceDirectory = async (
  directory: string,
  options: EntryOptions,
): Promise<CompiledInput> => {
  const files = getServiceFiles(directory).sort();
  const path = join(fileSystem.realpathSync(directory), SERVICE_ENTRY);
  if (files.includes(SERVICE_ENTRY)) {
    throw new TlaTypeScriptError(
      `tla-ts can't check ${directory} as a service: it holds a file named ${SERVICE_ENTRY}, the name of the entry that tla-ts makes`,
    );
  }
  const model = (await import("../typescript/spec/model")).compileModelToJsTla(
    getServiceEntry(files),
    path,
    await getJsTlaRuntime(),
    { ...options, isService: true },
  );
  if (model.isScript) {
    throw new TlaTypeScriptError(`tla-ts can't check ${directory}: it exports no function`);
  }
  return {
    path,
    specPath: join(dirname(path), `${model.name}.tla`),
    source: model.source,
    config: model.config,
    loadModule: model.loadModule,
    preparedModules: model.preparedModules,
    learnKeys: model.learnKeys,
    answerHost: model.answerHost,
    isScript: false,
    notes: model.notes,
    frame: model.frame,
    exportTables: model.exportTables,
    shownNames: model.shownNames,
    isLowered: model.isLowered,
    serviceVariables: model.serviceVariables,
  };
};
