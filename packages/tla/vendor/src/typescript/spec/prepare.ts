import type { Definition, Module } from "../../ast";
import { parseConfig } from "../../config";
import { createEnvironment } from "../../environment";
import { natives } from "../../js-tla-native";
import { TlaError } from "../../errors";
import { evaluateStartupDefinitions, getStartupValue } from "../../evaluate";
import type { OperatorLevels } from "../../levels";
import { tokenize } from "../../lexer";
import { parse } from "../../parser";
import { createCheckEnvironment } from "../../search";
import { getUnitTexts, type PreparedModule } from "../../tlc/order";
import {
  buildUniqueStringIndex,
  getPlainValues,
  getRankedStrings,
  getValueHash,
  type Value,
} from "../../values";
import {
  createPackedFactsMap,
  getPackedPreparedFacts,
  noteLetOwners,
  packPreparedFacts,
  type LetOwners,
} from "../../dependencies";
import {
  convertStreamToBinary,
  encodeGraph,
  lazyValue,
  type EncodedGraph,
} from "../../graph-codec";
import { createModuleView, getViewTables } from "../../module-view";
import { getLetInstanceExpansion } from "../../instances";
import { getDeferredBodyCheck } from "../../lazy-body";
import {
  assembleRuntime,
  createLibrary,
  type JsTlaFiles,
  getDependencies,
  getJsTlaTextsHash,
  HOOKS,
  type Library,
  readJsTlaFiles,
  readJsTlaTexts,
} from "./library";
import { CANONICAL_MODULE } from "./canonical";
import { NATIVE_MODULE } from "./native-module";
import { getClockDefinitions } from "./clock";
import { getRandomDefinitions } from "./random";
import {
  getRealmQuery,
  getRuntimeRealmKey,
  type HostRealm,
  isRejectedZone,
  type RuntimeRealm,
} from "./realm";
import {
  getHostDefinitions,
  getLocalDefinitions,
  getMessageDefinitions,
  getRealmDefinitions,
  INTERPRETER,
  RUNTIME_DEFINITIONS,
} from "./runtime";
import { getHostCalendars, getHostDateFormat, getHostTimeZone } from "./host-intl-data";
import { registerHostIntlData } from "./host-intl-loader";
import {
  AGENT_CONFIG,
  applyPreparedModuleGlobals,
  CONFIG,
  createJsTlaRuntime,
  getAgentSteps,
  getGlobalNames,
  getPreparedRealm,
  getSchedulingReason,
  getScriptSteps,
  OOB_TEXT_PREFIX,
  PREPARED_FILE,
  readPrepared,
  readPreparedHost,
  REALM_FILE,
  recordNodeRealm,
  ROOT,
  SCRIPT_STEPS,
  STREAMS_FILE,
  type Gate,
  type JsTlaRuntime,
  type LibraryParts,
  type WrittenPreparedHost,
  type PreparedHost,
  type RuntimeParts,
} from "./prepare-fast";

registerHostIntlData({ getHostCalendars, getHostDateFormat, getHostTimeZone });

export {
  AGENT_CONFIG,
  CONFIG,
  getAgentSteps,
  getSchedulingReason,
  getScriptSteps,
  ROOT,
  SCRIPT_STEPS,
  type Gate,
  type JsTlaRuntime,
};

export interface JsTlaHost {
  files: JsTlaFiles;
  realm: HostRealm;
  prepared?: PreparedHost;
}

const EMPTY_PROGRAM = [
  "---- MODULE ProgramCode ----",
  "EXTENDS ESRuntime",
  ...[...HOOKS].map(
    (hook) => `Program${hook[0]}(${hook[1]}) == Assert(FALSE, "a program without code")`,
  ),
  "RunProgram(s) == Ok(s, Undefined)",
  SCRIPT_STEPS,
  "====",
  "",
].join("\n");

const EXTENSIONS_PROGRAM = EMPTY_PROGRAM.replace(
  "EXTENDS ESRuntime",
  "EXTENDS ESRuntime, ESCanonical, ESNative",
);
const EXTENSION_TEXTS = [
  ["ESCanonical", CANONICAL_MODULE],
  ["ESNative", NATIVE_MODULE],
] as const;

const REALM_ROOTS = ["InitialState", "Intrinsics", "RealmProperties", "IntrinsicIndex"];

const prepare = (name: string, text: string): PreparedModule => {
  const tokens = tokenize(text);
  return {
    name,
    text,
    tokens,
    module: parse(text, "tlc", tokens),
    levels: undefined,
    texts: getUnitTexts(tokens),
  };
};

const files = { readFile: undefined, writeFile: undefined, makeDirectory: undefined };

const getOverrides = (library: Library, realm: RuntimeRealm) => {
  const base = getBaseOverrides(library, realm);
  const messages = [...base, ...getMessageDefinitions(library, base, realm)];
  const overrides = [...messages, ...getClockDefinitions(library, messages)];
  return [...overrides, ...getRandomDefinitions(library, overrides)];
};

const getBaseOverrides = (library: Library, realm: RuntimeRealm) => [
  ...RUNTIME_DEFINITIONS,
  ...getHostDefinitions(library),
  ...getLocalDefinitions(library),
  ...getRealmDefinitions(library, realm),
  {
    name: "InitialObjects",
    arity: 0,
    text: "InitialObjects == HeapOf(IntrinsicObjects(0, 1))",
  },
  {
    name: "InitialState",
    arity: 0,
    text: (library.definitions.get("InitialState")?.text ?? "")
      .replace("HeapOf(IntrinsicObjects(0, 1))", "InitialObjects")
      .replace(
        "jobs |-> <<>>,",
        'jobs |-> <<>>, tasks |-> <<>>, required |-> <<>>, hostHandler |-> Empty, written |-> FALSE, writeMark |-> [objects |-> 0, environments |-> 0], hostImport |-> Empty, frame |-> <<>>, task |-> [kind |-> "main"], contextFrame |-> Undefined, time |-> [nodes |-> <<>>, bounds |-> [i \\in 0..0 |-> [j \\in 0..0 |-> [c |-> [neg |-> FALSE, mag |-> <<>>], ns |-> TRUE]]], last |-> 0, forced |-> Empty, taken |-> <<>>],',
      ),
  },
  {
    name: "DescribeResult",
    arity: 1,
    text: `DescribeResult(r) ==
  IF IsObject(r.c.value) /\\ O(r.s, r.c.value).class = "error" /\\ "hostMessage" \\in DOMAIN O(r.s, r.c.value).slots
  THEN [name |-> ThrownNameUnits(ThrownName(r.s, r.c.value)), message |-> <<>>]
  ELSE DescribeThrown(r.s, r.c.value)`,
  },
];

const getModuleTexts = (library: Library, realm: RuntimeRealm) => [
  ...library.modules,
  ["ESRuntime", assembleRuntime(library, getOverrides(library, realm), INTERPRETER)] as const,
];

const prepareModules = (
  texts: readonly (readonly [string, string])[],
  extended: readonly PreparedModule[] = [],
  program = EMPTY_PROGRAM,
): PreparedModule[] => {
  const modules = texts.map((entry) => prepare(entry[0], entry[1]));
  const config = parseConfig(CONFIG);
  const levels = new Map<Module, (OperatorLevels | undefined)[]>();
  let warning: string | undefined;
  createEnvironment(config, {
    source: ROOT,
    loadModule: (name) => (name === "ProgramCode" ? program : undefined),
    preparedModules: [...extended, ...modules],
    natives,
    onModuleLevels: (module, moduleLevels) => levels.set(module, moduleLevels),
    print: (text) => {
      warning ??= text;
    },
    files,
  });
  if (warning !== undefined)
    throw new TlaError(`SANY's checks warn of JS.tla's runtime: ${warning}`);
  const accepted = modules.map((prepared) => ({
    ...prepared,
    levels: levels.get(prepared.module),
  }));
  const started = createCheckEnvironment(
    config,
    {
      source: ROOT,
      loadModule: (name) => (name === "ProgramCode" ? program : undefined),
      preparedModules: [...extended, ...accepted],
      natives,
    },
    () => {},
  ).specification;
  evaluateStartupDefinitions(started.startupModules, started.environment);
  const strings = getRankedStrings();
  const getFacts = (definitions: readonly Definition[]) =>
    createPackedFactsMap(
      packPreparedFacts(definitions, started.environment, started.environment.facts.words),
    );
  const letOwners: LetOwners = new WeakMap();
  for (const prepared of accepted) {
    for (const definition of prepared.module.definitions) noteLetOwners(definition, letOwners);
  }
  return accepted.map((prepared) => {
    const isRuntime = prepared.name === "ESRuntime";
    const valued = {
      ...prepared,
      texts: isRuntime
        ? { parsed: strings, strings: [], parsedIndex: buildUniqueStringIndex(strings) }
        : prepared.texts,
      values: new Map(
        prepared.module.definitions.flatMap((definition): [Definition, Value][] => {
          const value = getStartupValue(definition, started.environment);
          return value === undefined ? [] : [[definition, value]];
        }),
      ),
    };
    const viewTables = isRuntime ? getViewTables(valued) : undefined;
    const definitions = viewTables
      ? createModuleView({ ...valued, viewTables })(
          valued.module.definitions.map((definition) => definition.name),
        ).module.definitions
      : valued.module.definitions;
    return {
      ...valued,
      facts: getFacts(definitions),
      letOwners,
      hasLetInstances: getLetInstanceExpansion(valued.module, () => []) !== undefined,
      hasRuntimeVariables: /\b(?:TLCGet|Trace|CounterExample)\b/.test(valued.text),
      viewTables,
    };
  });
};

const encodePreparedModules = (modules: readonly PreparedModule[]) => {
  const entries = modules.map((prepared) => [...(prepared.values ?? [])]);
  const rawValues = entries.flat().map((entry) => entry[1]);
  for (let index = 0; index < rawValues.length; index++) getValueHash(rawValues[index]);
  const plain = getPlainValues(rawValues);
  let position = 0;
  const graph = {
    modules: modules.map((prepared, index) => ({
      name: prepared.name,
      text: prepared.text,
      module: prepared.module,
      levels: prepared.levels?.map((levels) => lazyValue(levels)),
      texts: prepared.texts,
      values: new Map(entries[index].map((entry) => [entry[0], lazyValue(plain[position++])])),
      facts: getPackedPreparedFacts(prepared.facts),
      hasLetInstances: prepared.hasLetInstances,
      hasRuntimeVariables: prepared.hasRuntimeVariables,
      viewTables: prepared.viewTables,
    })),
  };
  return encodeGraph(graph, getDeferredBodyCheck(modules));
};

const getLibraryParts = (
  library: Library,
  realm: RuntimeRealm,
  runtime: PreparedModule,
): LibraryParts => {
  const overridden = new Set(getOverrides(library, realm).map((override) => override.name));
  const realmNames = new Set(
    createModuleView(runtime)(REALM_ROOTS).module.definitions.map((definition) => definition.name),
  );
  const stubs = [...library.definitions.values()].filter(
    (definition) =>
      library.triggers.has(definition.group) &&
      definition.isStateful &&
      !/^(?:Is|Has)[A-Z]/.test(definition.name) &&
      !realmNames.has(definition.name),
  );
  const stubGroups = new Map(stubs.map((stub) => [stub.name, stub.group]));
  const dependencies = new Map(
    [...library.definitions.values()].map((definition) => [
      definition.name,
      getDependencies(definition.text),
    ]),
  );
  const getReachedStubs = (group: string) => {
    const visited = new Set<string>();
    const visit = (name: string): void => {
      if (visited.has(name)) return;
      visited.add(name);
      for (const item of dependencies.get(name) ?? []) visit(item);
    };
    for (const definition of [...library.definitions.values()].filter(
      (innerDefinition) => innerDefinition.group === group,
    ))
      visit(definition.name);
    return [...visited].filter((name) => {
      const stubGroup = stubGroups.get(name);
      return stubGroup !== undefined && stubGroup !== group;
    });
  };
  return {
    families: library.families,
    internalKeys: [...library.internalKeys],
    globals: getGlobalNames(library.properties),
    resumableSteps: [
      ...(library.definitions.get("ResumeFrame")?.text ?? "").matchAll(/frame\.step = "(\w+)"/g),
    ]
      .map((match) => match[1])
      .filter((name) => !overridden.has(name)),
    gates: [...library.triggers].map((entry) => ({
      group: entry[0],
      triggers: [...entry[1]],
      stubs: stubs
        .filter((stub) => stub.group === entry[0])
        .map((stub) => ({ name: stub.name, arity: stub.arity })),
      reached: getReachedStubs(entry[0]),
    })),
  };
};

const prepareLibrary = (library: Library, realm: RuntimeRealm): RuntimeParts => {
  const modules = prepareModules(getModuleTexts(library, realm));
  let extensions: PreparedModule[] | undefined;
  return {
    modules,
    getExtensions: () =>
      (extensions ??= prepareModules(EXTENSION_TEXTS, modules, EXTENSIONS_PROGRAM)),
    ...getLibraryParts(library, realm, modules[modules.length - 1]),
  };
};

// The Node whose realm a recorded host holds, the project's reference, which .node-version pins.
const REFERENCE_NODE = "26";

export const getRuntimeNote = (version: string, preparedRealmKey: string, realmKey: string) =>
  realmKey === preparedRealmKey
    ? undefined
    : `tla-ts prepares JS.tla for this Node's realm on Node ${version}, which takes several seconds; the prebuilt runtime holds another realm`;

const prepareDirectory = (directory: string) => {
  const innerFiles = readJsTlaFiles(directory);
  const library = createLibrary(innerFiles);
  const realmQuery = getRealmQuery(library);
  const realm = recordNodeRealm(realmQuery);
  return { files: innerFiles, realmQuery, realm, parts: prepareLibrary(library, realm) };
};

const getPreparedHost = (
  directory: string,
  prepared: ReturnType<typeof prepareDirectory>,
): PreparedHost => {
  const parts = prepared.parts;
  const graph = encodePreparedModules(parts.modules);
  const moduleGlobalRecords: Record<string, string | null> = {};
  for (const global of prepared.realm.moduleGlobals) {
    if (global.name === "localStorage") continue;
    moduleGlobalRecords[global.name] = global.record ?? null;
  }
  return {
    textsHash: getJsTlaTextsHash(readJsTlaTexts(directory)),
    realmKey: getRuntimeRealmKey(prepared.realm),
    nodeVersion: globalThis.process?.versions.node,
    moduleGlobalRecords,
    realmQuery: prepared.realmQuery,
    families: parts.families,
    gates: parts.gates,
    internalKeys: parts.internalKeys,
    resumableSteps: parts.resumableSteps,
    graph,
    extensions: encodePreparedModules(parts.getExtensions()),
  };
};

export const recordJsTlaHost = (directory: string): Required<JsTlaHost> => {
  const version = globalThis.process?.versions.node ?? "";
  if (version.split(".")[0] !== REFERENCE_NODE) {
    throw new TlaError(
      `tla-ts can't record the host on Node ${version}; it needs Node ${REFERENCE_NODE}`,
    );
  }
  const prepared = prepareDirectory(directory);
  return {
    files: prepared.files,
    realm: prepared.realm,
    prepared: getPreparedHost(directory, prepared),
  };
};

export const prepareHostRuntime = (host: JsTlaHost) => {
  const realm = {
    ...host.realm,
    isRejectedZone: (name: string) => isRejectedZone(globalThis, name),
  };
  return host.prepared !== undefined && host.prepared.realmKey === getRuntimeRealmKey(realm)
    ? createJsTlaRuntime(readPrepared(host.prepared), realm)
    : createJsTlaRuntime(prepareLibrary(createLibrary(host.files), realm), realm);
};

const OOB_TEXT_MIN_LENGTH = 4096;

export const writePreparedHost = (directory: string, host: Required<JsTlaHost>) => {
  const prepared = host.prepared;
  const fileSystem = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  const pushChunk = (bytes: Uint8Array): WrittenPreparedHost["binaryLayout"][number] => {
    const start = cursor;
    chunks.push(bytes);
    cursor += bytes.byteLength;
    return [start, bytes.byteLength];
  };
  const pushAlignedBytes = (text: string | undefined) => {
    const bytes =
      text === undefined || text.length === 0 ? new Uint8Array(0) : Buffer.from(text, "base64");
    if ((cursor & 3) !== 0) {
      const pad = 4 - (cursor & 3);
      chunks.push(new Uint8Array(pad));
      cursor += pad;
    }
    return pushChunk(bytes);
  };
  const graphBinary = convertStreamToBinary(
    prepared.graph.stream,
    prepared.graph.tables[3],
    prepared.graph.tables[5],
  );
  const extBinary = convertStreamToBinary(
    prepared.extensions.stream,
    prepared.extensions.tables[3],
    prepared.extensions.tables[5],
  );
  const encodeInt32Chunk = (
    values: number[] | undefined,
  ): WrittenPreparedHost["binaryLayout"][number] => {
    if (values === undefined || values.length === 0) return [0, 0];
    if ((cursor & 3) !== 0) {
      const pad = 4 - (cursor & 3);
      chunks.push(new Uint8Array(pad));
      cursor += pad;
    }
    const array = Int32Array.from(values);
    return pushChunk(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  };
  const encodeFloat64Chunk = (
    values: readonly number[] | Float64Array,
  ): WrittenPreparedHost["binaryLayout"][number] => {
    if (values.length === 0) return [0, 0];
    if ((cursor & 7) !== 0) {
      const pad = 8 - (cursor & 7);
      chunks.push(new Uint8Array(pad));
      cursor += pad;
    }
    const array = values instanceof Float64Array ? values : Float64Array.from(values);
    return pushChunk(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  };
  const graphStrings = prepared.graph.tables[0].slice();
  const textSlices: WrittenPreparedHost["textSlices"] = [];
  for (let index = 0; index < graphStrings.length; index++) {
    const value = graphStrings[index];
    if (value.length >= OOB_TEXT_MIN_LENGTH) {
      const [offset, length] = pushChunk(Buffer.from(value, "utf8"));
      const sliceIndex = textSlices.length;
      textSlices.push([index, offset, length]);
      graphStrings[index] = `${OOB_TEXT_PREFIX}${sliceIndex}`;
    }
  }
  const extDeferred = prepared.extensions.tables[4];
  const extTables: EncodedGraph["tables"] =
    extDeferred !== undefined
      ? [
          prepared.extensions.tables[0],
          prepared.extensions.tables[1],
          prepared.extensions.tables[2],
          [],
          extDeferred,
        ]
      : [
          prepared.extensions.tables[0],
          prepared.extensions.tables[1],
          prepared.extensions.tables[2],
        ];
  const binaryLayout: WrittenPreparedHost["binaryLayout"] = [
    pushChunk(graphBinary.bytes),
    pushAlignedBytes(prepared.graph.bytes),
    pushChunk(extBinary.bytes),
    pushAlignedBytes(prepared.extensions.bytes),
    encodeInt32Chunk(graphBinary.starts),
    encodeInt32Chunk(graphBinary.lazyStarts),
    encodeInt32Chunk(extBinary.starts),
    encodeInt32Chunk(extBinary.lazyStarts),
    encodeFloat64Chunk(prepared.graph.tables[2]),
    pushChunk(Buffer.from(JSON.stringify(extTables), "utf8")),
  ];
  const graphDeferred = prepared.graph.tables[4];
  const graphTables: EncodedGraph["tables"] =
    graphDeferred !== undefined
      ? [graphStrings, prepared.graph.tables[1], [], [], graphDeferred]
      : [graphStrings, prepared.graph.tables[1], []];
  fileSystem.writeFileSync(
    path.join(directory, PREPARED_FILE),
    JSON.stringify({
      ...prepared,
      graph: { tables: graphTables },
      extensions: { tables: [[], [], []] },
      binaryLayout,
      binaryStream: true,
      textSlices,
    } satisfies WrittenPreparedHost),
  );
  fileSystem.writeFileSync(path.join(directory, STREAMS_FILE), Buffer.concat(chunks, cursor));
  fileSystem.writeFileSync(path.join(directory, REALM_FILE), JSON.stringify(host.realm));
};

export const prepareRuntime = (directory: string) => {
  const loaded = readPreparedHost(false);
  const prepared = loaded?.prepared;
  if (prepared?.textsHash === getJsTlaTextsHash(readJsTlaTexts(directory))) {
    const realm = getPreparedRealm(prepared);
    const realmKey = getRuntimeRealmKey(realm);
    if (realmKey === prepared.realmKey) {
      applyPreparedModuleGlobals(realm, prepared);
      return createJsTlaRuntime(
        readPrepared(prepared, loaded?.oobTexts, loaded?.loadExtensionsGraph),
        realm,
      );
    }
    const live = prepareDirectory(directory);
    return {
      ...createJsTlaRuntime(live.parts, live.realm),
      note: getRuntimeNote(globalThis.process.versions.node, prepared.realmKey, realmKey),
    };
  }
  const live = prepareDirectory(directory);
  return createJsTlaRuntime(live.parts, live.realm);
};

export const prepareDifferentialRuntime = (directory: string) => {
  const live = prepareDirectory(directory);
  const built = readPreparedHost(true)?.prepared;
  const difference = Object.entries(getPreparedHost(directory, live)).find(
    (entry) => JSON.stringify(entry[1]) !== JSON.stringify(built && Reflect.get(built, entry[0])),
  );
  if (difference !== undefined) {
    throw new TlaError(
      `the runtime that the build prepared differs in its ${difference[0]} from the one prepared at run time`,
    );
  }
  return createJsTlaRuntime(live.parts, live.realm);
};
