import { TlaError } from "../../errors";
import { getUnitsOf } from "./units";
interface Definition {
  name: string;
  text: string;
  arity: number;
  isEager: boolean;
  isStateful: boolean;
  group: string;
}

export interface Family {
  name: string;
  group: string;
}

export interface GeneratedDefinition {
  name: string;
  text: string;
  arity: number;
}

export interface OwnedProperty {
  owner: string;
  key: string;
}

export interface Library {
  definitions: Map<string, Definition>;
  order: string[];
  families: Family[];
  triggers: Map<string, Set<string>>;
  internalKeys: Set<string>;
  properties: OwnedProperty[];
  modules: Map<string, string>;
}

const HEADER = /^([A-Z][A-Za-z0-9_]*)(?:\((.*)\))?\s*==/;
const GENERATED_HEADER = /^([A-Z][A-Za-z0-9_]*)(?:\((.*?)\))?\s*==/;

export interface DefinitionPatch {
  name: string;
  from: string;
  to: string;
  isEvery?: boolean;
}

export const getGeneratedDefinition = (text: string): GeneratedDefinition => {
  const header = GENERATED_HEADER.exec(text);
  return {
    name: header?.[1] ?? "",
    arity: header?.[2] === undefined ? 0 : header[2].split(",").length,
    text,
  };
};

export const getPatchedDefinitions = (
  library: Library,
  overrides: readonly GeneratedDefinition[],
  patches: readonly DefinitionPatch[],
) => {
  const patched = new Map(overrides.map((definition) => [definition.name, definition]));
  const changed = new Map<string, GeneratedDefinition>();
  for (const patch of patches) {
    const definition =
      changed.get(patch.name) ?? patched.get(patch.name) ?? library.definitions.get(patch.name);
    if (definition === undefined || !definition.text.includes(patch.from)) {
      throw new TlaError(`JS.tla's ${patch.name} no longer reads as the compiled spec patches it`);
    }
    changed.set(patch.name, {
      ...definition,
      text:
        patch.isEvery === true
          ? definition.text.replaceAll(patch.from, patch.to)
          : definition.text.replace(patch.from, patch.to),
    });
  }
  return [...changed.values()];
};

const getHeader = (definition: string) =>
  definition.split("\n").find((line) => !line.startsWith("\\*")) ?? "";

export const getDependencies = (text: string) => [
  ...new Set(
    text
      .slice(text.indexOf("=="))
      .replace(/\\\*.*$/gm, "")
      .replace(/"[^"\\]*(?:\\.[^"\\]*)*"/g, '""')
      .match(/\b[A-Z][A-Za-z0-9_]*\b/g) ?? [],
  ),
];

const splitDefinitions = (text: string) =>
  text
    .split(/\n(?=(?:\\\*.*\n)*[A-Z][A-Za-z0-9_]*(?:\(.*\))?\s*==)/)
    .map((definition) => definition.trimEnd())
    .filter((definition) => HEADER.test(getHeader(definition)));

const getGroup = (part: string) =>
  part.startsWith("83-regexp")
    ? "83-regexp"
    : part.startsWith("84-")
      ? "84"
      : part.startsWith("89-")
        ? "89"
        : part;

const GATED_GROUPS = [
  "77-json.tla",
  "79-proxy.tla",
  "81-collections.tla",
  "81-disposable.tla",
  "81-iterator.tla",
  "81-shadowrealm.tla",
  "82-date.tla",
  "83-regexp",
  "84",
  "86-promise.tla",
  "87-eval.tla",
  "88-modules.tla",
  "89",
  "90-intl.tla",
];

const EXTRA_TRIGGERS = new Map([
  ["83-regexp", ["match", "matchAll", "replace", "replaceAll", "search", "split"]],
  ["79-proxy.tla", ["createRealm"]],
  ["88-modules.tla", ["createRealm"]],
  ["81-iterator.tla", ["values", "keys", "entries"]],
  ["86-promise.tla", ["waitAsync", "disposeAsync", "asyncDispose"]],
  [
    "90-intl.tla",
    [
      "toLocaleString",
      "toLocaleDateString",
      "toLocaleTimeString",
      "localeCompare",
      "toLocaleLowerCase",
      "toLocaleUpperCase",
    ],
  ],
  ["89", ["toTemporalInstant", "DurationFormat", "DateTimeFormat"]],
  ["82-date.tla", ["DateTimeFormat"]],
]);

const ITERATOR_PROTOTYPES = new Set(["IteratorPrototype", "AsyncIteratorPrototype"]);

interface PartTables {
  groups: [name: string, group: string][];
  triggers: [group: string, words: string[]][];
  properties: OwnedProperty[];
}

export interface JsTlaFiles {
  core: string;
  tables: PartTables;
  modules: [name: string, text: string][];
}

const getPartTables = (files: [name: string, text: string][]): PartTables => {
  const parts = files.map((part) => ({ group: getGroup(part[0]), text: part[1] }));
  const groupOf = new Map(
    parts.flatMap((part) =>
      splitDefinitions(part.text).flatMap((definition) => {
        const name = HEADER.exec(getHeader(definition))?.[1];
        return name === undefined ? [] : [[name, part.group] as const];
      }),
    ),
  );
  const triggers = new Map(
    GATED_GROUPS.map((group) => [group, new Set(EXTRA_TRIGGERS.get(group) ?? [])]),
  );
  for (const part of parts) {
    for (const match of part.text.matchAll(/GlobalLink\("[A-Za-z0-9_]+", N\("([^"]+)"\)\)/g)) {
      triggers.get(part.group)?.add(match[1]);
    }
    for (const table of part.text.matchAll(/^[A-Z][A-Za-z0-9]*Names ==\n?((?:.*\n)*?)(?=^\S)/gm)) {
      for (const match of table[1].matchAll(/"([A-Z][A-Za-z0-9]*)"/g)) {
        triggers.get(part.group)?.add(match[1]);
      }
    }
    for (const match of part.text.matchAll(
      /\b(?:M|G)\("([A-Za-z0-9_]+)", SV\("([^"]+)"\), "([A-Za-z0-9]+)"/g,
    )) {
      if (!match[1].endsWith("Prototype")) {
        triggers.get(groupOf.get(`${match[3]}Builtin`) ?? "")?.add(match[2]);
      }
    }
    for (const match of part.text.matchAll(
      /\b(?:M|G)\("([A-Za-z]+)", (?:SV\("([^"]+)"\)|Sym([A-Za-z]+)), "([A-Za-z0-9]+)"/g,
    )) {
      if (ITERATOR_PROTOTYPES.has(match[1])) {
        triggers
          .get(groupOf.get(`${match[4]}Builtin`) ?? "")
          ?.add(match[2] ?? `${match[3].charAt(0).toLowerCase()}${match[3].slice(1)}`);
      }
    }
  }
  return {
    groups: [...groupOf],
    triggers: [...triggers].map((entry) => [entry[0], [...entry[1]]]),
    properties: parts.flatMap((part) => [
      ...[...part.text.matchAll(/\b(?:M|G|V|L)\("([A-Za-z0-9_]+)", SV\("([^"]+)"\)/g)].map(
        (match) => ({
          owner: match[1],
          key: match[2],
        }),
      ),
      ...[...part.text.matchAll(/GlobalLink\("[A-Za-z0-9_]+", N\("([^"]+)"\)\)/g)].map((match) => ({
        owner: "GlobalObject",
        key: match[1],
      })),
      ...[
        ...part.text.matchAll(
          /^(?:NativeErrors|[A-Z][A-Za-z0-9]*Names) ==\n?((?:.*\n)*?)(?=^\S)/gm,
        ),
      ].flatMap((table) =>
        [...table[1].matchAll(/"([A-Z][A-Za-z0-9]*(?:Error|Array))"/g)].map((match) => ({
          owner: "GlobalObject",
          key: match[1],
        })),
      ),
    ]),
  };
};

interface JsTlaTexts {
  core: string;
  parts: [name: string, text: string][];
  modules: [name: string, text: string][];
}

// Bun lists a directory in the order the file system keeps it, and Node sorts it.
const readPartNames = (partsDirectory: string) =>
  process
    .getBuiltinModule("node:fs")
    .readdirSync(partsDirectory)
    .filter((name) => name.endsWith(".tla"))
    .sort();

export const readJsTlaTexts = (directory: string): JsTlaTexts => {
  const files = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const read = (...names: string[]) => files.readFileSync(path.join(directory, ...names), "utf8");
  return {
    core: read("JS.tla"),
    parts: readPartNames(path.join(directory, "parts")).map((name) => [name, read("parts", name)]),
    modules: ["ESNumber", "ESBigNat"].map((name) => [name, read(`${name}.tla`)]),
  };
};

const isAsciiBufferFallback = (buffer: Uint8Array) => {
  for (let index = 0; index < buffer.length; index++) {
    if (buffer[index] >= 128) return false;
  }
  return true;
};

export const getJsTlaDirectoryHash = (directory: string) => {
  const files = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const hash = process.getBuiltinModule("node:crypto").createHash("sha256");
  const isAsciiBuffer = process.getBuiltinModule("node:buffer")?.isAscii ?? isAsciiBufferFallback;
  const updateBuffer = (buffer: Buffer) => {
    if (isAsciiBuffer(buffer)) {
      hash.update(`${buffer.byteLength}:`).update(buffer);
    } else {
      const text = buffer.toString("utf8");
      hash.update(`${text.length}:`).update(text);
    }
  };
  const updateString = (text: string) => {
    hash.update(`${text.length}:`).update(text);
  };
  updateBuffer(files.readFileSync(path.join(directory, "JS.tla")));
  const partsDirectory = path.join(directory, "parts");
  const partNames = readPartNames(partsDirectory);
  for (let index = 0; index < partNames.length; index++) {
    const name = partNames[index];
    updateString(name);
    updateBuffer(files.readFileSync(path.join(partsDirectory, name)));
  }
  updateString("ESNumber");
  updateBuffer(files.readFileSync(path.join(directory, "ESNumber.tla")));
  updateString("ESBigNat");
  updateBuffer(files.readFileSync(path.join(directory, "ESBigNat.tla")));
  return hash.digest("hex");
};

export const getJsTlaTextsHash = (texts: JsTlaTexts) => {
  const hash = process.getBuiltinModule("node:crypto").createHash("sha256");
  for (const text of [texts.core, ...[...texts.parts, ...texts.modules].flat()]) {
    hash.update(`${text.length}:`).update(text);
  }
  return hash.digest("hex");
};

export const readJsTlaFiles = (directory: string): JsTlaFiles => {
  const texts = readJsTlaTexts(directory);
  return { core: texts.core, tables: getPartTables(texts.parts), modules: texts.modules };
};

export const createLibrary = (files: JsTlaFiles): Library => {
  const core = files.core;
  const body = core.slice(core.lastIndexOf("\nRECURSIVE "), core.lastIndexOf("\n===="));
  const groupOf = new Map(files.tables.groups);
  const definitions = new Map<string, Definition>();
  const order: string[] = [];
  for (const text of splitDefinitions(body.slice(body.indexOf("\n", 1)))) {
    const match = HEADER.exec(getHeader(text));
    if (match === null) continue;
    definitions.set(match[1], {
      name: match[1],
      text,
      arity: match[2] === undefined ? 0 : match[2].split(",").length,
      isEager: match[2] === undefined || match[2].includes("("),
      isStateful: match[2]?.split(",")[0].trim() === "s",
      group: groupOf.get(match[1]) ?? "",
    });
    order.push(match[1]);
  }
  const modules = new Map(files.modules);
  return {
    definitions,
    order,
    families: [...core.matchAll(/id\[1\] = "([A-Za-z0-9]+)" -> \1Builtin/g)].map((match) => ({
      name: match[1],
      group: groupOf.get(`${match[1]}Builtin`) ?? "",
    })),
    triggers: new Map(files.tables.triggers.map((entry) => [entry[0], new Set(entry[1])])),
    internalKeys: new Set(
      [...definitions.values()]
        .filter((definition) => !definition.name.endsWith("Properties"))
        .flatMap((definition) =>
          [...definition.text.matchAll(/\b(?:SV|N)\("([^"]+)"\)/g)].map((match) => match[1]),
        ),
    ),
    properties: files.tables.properties,
    modules,
  };
};

export const foldNames = (text: string) =>
  text.replace(/\b(N|SV)\("((?:[^"\\]|\\.)*)"\)/g, (_value, operator: string, literal: string) => {
    const units = getUnitsOf(JSON.parse(`"${literal}"`));
    return operator === "N" ? units : `Str(${units})`;
  });

const UNUSED = new Set(["SV", "HarnessResult", "RunFrom", "RunModuleFrom"]);

const getParameters = (arity: number) =>
  Array.from({ length: arity }, (_value, index) => `p${index + 1}`).join(", ");

const getStub = (definition: Definition) =>
  `${definition.name}(${getParameters(definition.arity)}) ==\n  Assert(FALSE, "tla-ts can't run ${definition.name}, which a compiled spec leaves out of JS.tla")`;

export const HOOKS = new Map([
  ["CallCode", "s, f, ctx, args, id"],
  ["LoopIteration", "s, ctx, loop, v"],
  ["CallBuiltin", "s, f, id, this, args, nt"],
  ["InstantiateCode", "s, ctx, id"],
  ["SourceUnits", "t"],
  ["RunBody", "s, ctx, body"],
  ["ResumeCode", "args, r"],
  ["HostTimeZone", "key"],
  ["HostFileLocation", "file"],
  ["HostFilePath", "file"],
  ["HostModulePackageJson", "file"],
  ["HostReactFile", "file"],
  ["HostProcess", "key"],
  ["HostBuiltinModule", "id"],
  ["HostNavigator", "key"],
  ["HostEntryFrames", "file"],
  ["HostDefaultStackTraceLimit", "file"],
  ["HostDateFormat", "key"],
  ["HostLocale", "tag"],
  ["HostRealmFact", "name"],
  ["HostParseDate", "u"],
  ["HostCalendarYear", "key"],
  ["HostCalendarMonthDay", "key"],
  ["HostIntl", "key"],
  ["HostLearn", "key"],
  ["HostDomOwners", "kind, fallback, key"],
  ["IsEmptyFunctionCode", "id"],
  ["IsRuntimeNamedClass", "pos"],
  ["ModuleNode", "id"],
  ["ModuleDeclarations", "s, ctx, node"],
]);

export const assembleRuntime = (
  library: Library,
  overrides: readonly GeneratedDefinition[],
  cut: ReadonlySet<string>,
) => {
  const replaced = new Map(overrides.map((definition) => [definition.name, definition]));
  const kept = library.order.flatMap((name) => {
    const definition = library.definitions.get(name);
    return definition === undefined || UNUSED.has(name) || HOOKS.has(name) || replaced.has(name)
      ? []
      : [definition];
  });
  const stubs = kept.filter((definition) => cut.has(definition.name) && definition.arity > 0);
  const copied = kept.filter((definition) => !stubs.includes(definition));
  const recursive = [
    ...copied.filter((definition) => !definition.isEager),
    ...stubs,
    ...replaced.values(),
  ].filter((definition) => definition.arity > 0);
  return foldNames(
    [
      "---- MODULE ESRuntime ----",
      "EXTENDS Integers, Sequences, FiniteSets, TLC, ESNumber",
      "CONSTANTS None, Empty, Absent",
      ...[...HOOKS].map(
        (hook) =>
          `${hook[0]}(${hook[1]}) == Assert(FALSE, "tla-ts can't run ${hook[0]} without a program")`,
      ),
      // TLC's level check walks every operator body it applies, but not an operator argument's.
      "ApplyTo(F(_), x) == F(x)",
      ...recursive.map(
        (definition) =>
          `RECURSIVE ${definition.name}(${Array.from({ length: definition.arity }, () => "_").join(", ")})`,
      ),
      ...copied.filter((definition) => definition.isEager).map((definition) => definition.text),
      ...[...replaced.values()]
        .filter((definition) => definition.arity === 0)
        .map((definition) => definition.text),
      ...copied.filter((definition) => !definition.isEager).map((definition) => definition.text),
      ...stubs.map(getStub),
      ...[...replaced.values()]
        .filter((definition) => definition.arity > 0)
        .map((definition) => definition.text),
      "====",
      "",
    ].join("\n"),
  );
};

const LOCALE_FORMATTING = [
  ["Number", "toLocaleString"],
  ["BigInt", "toLocaleString"],
  ["Array", "toLocaleString"],
  ["TypedArray", "toLocaleString"],
  ["Object", "toLocaleString"],
  ["String", "localeCompare"],
  ["Date", "toLocaleString"],
  ["Date", "toLocaleDateString"],
  ["Date", "toLocaleTimeString"],
];

export const getCallBuiltin = (
  name: string,
  families: readonly Family[],
  stoppedMethods: readonly string[],
) =>
  [
    `${name}(s, f, id, this, args, nt) ==`,
    `  IF (HostValueIn(args) \\/ HostValueIn(<<this>>)) /\\ ~RandomBuiltinAllowed(id, this, args) THEN RandomReadStop ELSE`,
    `  IF id[2] \\in {${stoppedMethods.map((method) => `"${method}"`).join(", ")}} /\\ id[1] \\notin {${families
      .filter((family) => family.group === "89")
      .map((family) => `"${family.name}"`)
      .join(
        ", ",
      )}} /\\ id \\notin {${LOCALE_FORMATTING.map((pair) => `<<"${pair[0]}", "${pair[1]}">>`).join(", ")}} THEN Assert(FALSE, "tla-ts can't run a built-in whose result depends on the host's locale") ELSE`,
    ...families.map(
      (family, index) =>
        `  ${index === 0 ? "CASE" : "  []"} id[1] = "${family.name}" -> ${family.name}Builtin(s, f, id[2], this, args, nt)`,
    ),
    `    [] OTHER -> Assert(FALSE, "tla-ts can't run a built-in that this program's spec leaves out of JS.tla")`,
  ].join("\n");
