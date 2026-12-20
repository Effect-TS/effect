import {
  getModuleUnitLocation,
  type Definition,
  type Expression,
  type Module,
  type ModuleUnit,
  type SourceLocation,
} from "./ast";
import type { Token } from "./lexer";
import type { OperatorLevels } from "./levels";
import { parseModule } from "./parser";
import { getUnitTexts, type ModuleTexts, type PreparedModule } from "./tlc/order";
import type { Value } from "./values";

const STAND_IN_BODY = parseModule(
  "---- MODULE StandIn ----\nStandIn == CHOOSE value \\in {} : TRUE\n====",
).definitions[0].body;

const withBody = (definition: Definition, body: Expression): Definition =>
  Object.create(Object.prototype, {
    body: { value: body, writable: true, enumerable: true, configurable: true },
    ...Object.fromEntries(
      Object.entries(Object.getOwnPropertyDescriptors(definition)).filter(
        (entry) => entry[0] !== "body",
      ),
    ),
  });

// Characters and operators whose presence in a definition changes how TLC fingerprints strings.
const WIDE_TOKEN = /[\u0100-\uffff]|^(?:nd)?JsonDeserialize$/;

const getReadNames = (text: string) => text.match(/\b[A-Z]\w*\b/g) ?? [];

const getUnitNames = (unit: ModuleUnit) =>
  unit.kind === "Definition"
    ? [unit.definition.name]
    : unit.kind === "Recursive"
      ? unit.declarations.map((declaration) => declaration.name)
      : [];

const getModuleView = (module: Module, isKept: (location: SourceLocation) => boolean): Module => ({
  ...module,
  modules: module.modules.filter((nested) => isKept(nested.location)),
  constants: module.constants.filter((constant) => isKept(constant.location)),
  variables: module.variables.filter((variable) => isKept(variable.location)),
  definitions: module.definitions.filter((definition) => isKept(definition.location)),
  instances: module.instances.filter((instance) => isKept(instance.location)),
  assumptions: module.assumptions.filter((assumption) => isKept(assumption.location)),
  theorems: module.theorems.filter((theorem) => isKept(theorem.location)),
  uses: module.uses.filter((use) => isKept(use.location)),
  units: module.units.filter((unit) => isKept(getModuleUnitLocation(unit))),
});

const packIntArrays = (lists: readonly number[][]) => {
  const offsets = new Int32Array(lists.length + 1);
  let total = 0;
  for (let index = 0; index < lists.length; index++) {
    offsets[index] = total;
    total += lists[index].length;
  }
  offsets[lists.length] = total;
  const data = new Int32Array(total);
  for (let index = 0; index < lists.length; index++) {
    data.set(lists[index], offsets[index]);
  }
  return { offsets, data };
};

export interface ViewTables {
  nameIds: Map<string, number>;
  prefixBits: Uint32Array;
  minNameLen: number;
  maxNameLen: number;
  nameUnitOffsets: Int32Array;
  nameUnitData: Int32Array;
  unitNameOffsets: Int32Array;
  unitNameData: Int32Array;
  unitReadOffsets: Int32Array;
  unitReadData: Int32Array;
  rootReadIds: Int32Array;
  lineUnits: Int32Array;
  unitStarts: Int32Array;
  unitTextsInOrder?: ModuleTexts[];
  unitTokenStarts: Int32Array;
  isStoodIn: Uint8Array;
}

class ViewValues extends Map<Definition, Value> {
  readonly #originals: ReadonlyMap<Definition, Definition>;
  readonly #source: ReadonlyMap<Definition, Value>;

  constructor(
    originals: ReadonlyMap<Definition, Definition>,
    source: ReadonlyMap<Definition, Value>,
  ) {
    super();
    this.#originals = originals;
    this.#source = source;
  }

  override get size() {
    return this.#originals.size;
  }

  override has(definition: Definition) {
    return this.#originals.has(definition);
  }

  override get(definition: Definition) {
    const original = this.#originals.get(definition);
    return original === undefined ? undefined : this.#source.get(original);
  }

  #getAll() {
    const all = new Map<Definition, Value>();
    for (const [definition, original] of this.#originals) {
      const value = this.#source.get(original);
      if (value !== undefined) all.set(definition, value);
    }
    return all;
  }

  override forEach(
    callback: (value: Value, definition: Definition, map: Map<Definition, Value>) => void,
  ) {
    for (const [definition, value] of this.#getAll()) callback(value, definition, this);
  }

  override entries() {
    return this.#getAll().entries();
  }

  override keys() {
    return this.#originals.keys();
  }

  override values() {
    return this.#getAll().values();
  }

  override [Symbol.iterator]() {
    return this.entries();
  }
}

export const getViewTables = (prepared: PreparedModule): ViewTables => {
  const moduleLines = prepared.text.split("\n");
  const firstColumns = new Int32Array(moduleLines.length).fill(-1);
  for (let index = prepared.tokens.length - 1; index >= 0; index--) {
    firstColumns[prepared.tokens[index].line - 1] = prepared.tokens[index].column;
  }
  const isCleanStart = (line: number) =>
    moduleLines[line].slice(0, firstColumns[line] - 1).trim() === "";
  const unitStartNames = new Map<number, string[]>([[0, []]]);
  let lastStart = 0;
  const addUnitStart = (line: number, names: string[]) => {
    const start = isCleanStart(line) ? line : lastStart;
    lastStart = Math.max(lastStart, start);
    const existing = unitStartNames.get(start);
    if (existing === undefined) {
      unitStartNames.set(start, names);
      return;
    }
    for (const name of names) existing.push(name);
  };
  for (const unit of prepared.module.units)
    addUnitStart(getModuleUnitLocation(unit).line - 1, getUnitNames(unit));
  addUnitStart(prepared.tokens[prepared.tokens.length - 1].line - 1, []);
  const units = [...unitStartNames].sort((left, right) => left[0] - right[0]);
  const unitStarts = Int32Array.from(units, (entry) => entry[0]);
  const unitNames = units.map((entry) => entry[1]);
  const nameIds = new Map<string, number>();
  const prefixBits = new Uint32Array(128);
  let minNameLen = Infinity;
  let maxNameLen = 0;
  const nameUnits: number[][] = [];
  for (let position = 0; position < unitNames.length; position++) {
    for (const name of unitNames[position]) {
      const id = nameIds.get(name);
      if (id === undefined) {
        nameIds.set(name, nameUnits.length);
        nameUnits.push([position]);
        const len = name.length;
        if (len < minNameLen) minNameLen = len;
        if (len > maxNameLen) maxNameLen = len;
        if (len > 0) {
          const c0 = name.charCodeAt(0);
          const c1 = len > 1 ? name.charCodeAt(1) : 0;
          if (c0 < 128 && c1 < 128) {
            const bitIndex = ((c0 & 63) << 6) | (c1 & 63);
            prefixBits[bitIndex >>> 5] |= 1 << (bitIndex & 31);
          }
        }
      } else nameUnits[id].push(position);
    }
  }
  const seen = new Uint8Array(nameIds.size);
  const getNameIds = (names: string[]) => {
    const ids: number[] = [];
    for (const name of names) {
      const id = nameIds.get(name);
      if (id === undefined || seen[id] === 1) continue;
      seen[id] = 1;
      ids.push(id);
    }
    for (const id of ids) seen[id] = 0;
    return ids;
  };
  const unitNameIds = unitNames.map(getNameIds);
  const unitReadIds: number[][] = [];
  unitReadIds.length = unitStarts.length;
  const rootReadIds: number[] = [];
  const isRootRead = new Uint8Array(nameIds.size);
  const lineUnits = new Int32Array(moduleLines.length);
  const unitTokenStarts = new Int32Array(unitStarts.length + 1);
  let tokenIndex = 0;
  for (let position = 0; position < unitStarts.length; position++) {
    const start = unitStarts[position];
    const end = unitStarts[position + 1] ?? moduleLines.length;
    lineUnits.fill(position, start, end);
    const reads = moduleLines[start].startsWith("RECURSIVE ")
      ? []
      : getNameIds(getReadNames(moduleLines.slice(start, end).join("\n")));
    unitReadIds[position] = reads;
    if (unitNames[position].length === 0) {
      for (const id of reads) {
        if (isRootRead[id] === 1) continue;
        isRootRead[id] = 1;
        rootReadIds.push(id);
      }
    }
    while (tokenIndex < prepared.tokens.length && prepared.tokens[tokenIndex].line <= end)
      tokenIndex++;
    unitTokenStarts[position + 1] = tokenIndex;
  }
  const values = prepared.values ?? new Map();
  const unitTextsInOrder =
    values.size > 0 && prepared.texts !== undefined
      ? undefined
      : unitNames.map((_names, unit) =>
          getUnitTexts(prepared.tokens.slice(unitTokenStarts[unit], unitTokenStarts[unit + 1])),
        );
  const definitions = new Map(
    prepared.module.definitions.map((definition) => [definition.name, definition]),
  );
  const isStoodIn = Uint8Array.from(unitNames, (names, position) =>
    names.length > 0 &&
    names.every((name) => {
      const definition = definitions.get(name);
      return (
        definition?.kind === "Operator" && definition.params.length === 0 && values.has(definition)
      );
    }) &&
    !prepared.tokens
      .slice(unitTokenStarts[position], unitTokenStarts[position + 1])
      .some((token) => WIDE_TOKEN.test(token.text))
      ? 1
      : 0,
  );
  for (let unit = 0; unit < isStoodIn.length; unit++) {
    if (isStoodIn[unit] === 1) unitReadIds[unit] = [];
  }
  const packedNameUnits = packIntArrays(nameUnits);
  const packedUnitNames = packIntArrays(unitNameIds);
  const packedUnitReads = packIntArrays(unitReadIds);
  return {
    nameIds,
    prefixBits,
    minNameLen,
    maxNameLen,
    nameUnitOffsets: packedNameUnits.offsets,
    nameUnitData: packedNameUnits.data,
    unitNameOffsets: packedUnitNames.offsets,
    unitNameData: packedUnitNames.data,
    unitReadOffsets: packedUnitReads.offsets,
    unitReadData: packedUnitReads.data,
    rootReadIds: Int32Array.from(rootReadIds),
    lineUnits,
    unitStarts,
    ...(unitTextsInOrder === undefined ? {} : { unitTextsInOrder }),
    unitTokenStarts,
    isStoodIn,
  };
};

const BLOOM_WORDS = 1024;
const BLOOM_MASK = (BLOOM_WORDS << 5) - 1;

const buildNameBloom = (nameIds: ReadonlyMap<string, number>) => {
  const bits = new Uint32Array(BLOOM_WORDS);
  for (const name of nameIds.keys()) {
    const len = name.length;
    const c0 = len > 0 ? name.charCodeAt(0) : 0;
    const c1 = len > 1 ? name.charCodeAt(1) : 0;
    const cLast = len > 0 ? name.charCodeAt(len - 1) : 0;
    const cMid = len > 2 ? name.charCodeAt(len >>> 1) : 0;
    const h1 =
      (Math.imul(len ^ (c0 << 7) ^ (cLast << 14), 0x9e3779b1) ^
        Math.imul(c1 ^ (cMid << 8), 0x85ebca6b)) >>>
      0;
    const h2 =
      (Math.imul(cLast ^ (c1 << 6) ^ (len << 13), 0xc2b2ae35) ^
        Math.imul(c0 ^ (cMid << 9), 0x27d4eb2f)) >>>
      0;
    const b1 = h1 & BLOOM_MASK;
    const b2 = h2 & BLOOM_MASK;
    bits[b1 >>> 5] |= 1 << (b1 & 31);
    bits[b2 >>> 5] |= 1 << (b2 & 31);
  }
  return bits;
};

const getKeptUnits = (
  tables: ViewTables,
  bloomBits: Uint32Array,
  names: readonly string[],
  leaves: readonly string[],
) => {
  const nameIds = tables.nameIds;
  const nameCount = nameIds.size;
  const isLeaf = new Uint8Array(nameCount);
  for (let index = 0; index < leaves.length; index++) {
    const id = nameIds.get(leaves[index]);
    if (id !== undefined) isLeaf[id] = 1;
  }
  const keptNames = new Uint8Array(nameCount);
  const pending = new Int32Array(nameCount);
  let pendingTop = 0;
  const minNameLen = tables.minNameLen;
  const maxNameLen = tables.maxNameLen;
  for (let index = 0; index < names.length; index++) {
    const name = names[index];
    const len = name.length;
    if (len < minNameLen || len > maxNameLen) continue;
    const c0 = name.charCodeAt(0);
    const c1 = len > 1 ? name.charCodeAt(1) : 0;
    const cLast = name.charCodeAt(len - 1);
    const cMid = len > 2 ? name.charCodeAt(len >>> 1) : 0;
    const h1 =
      (Math.imul(len ^ (c0 << 7) ^ (cLast << 14), 0x9e3779b1) ^
        Math.imul(c1 ^ (cMid << 8), 0x85ebca6b)) >>>
      0;
    const b1 = h1 & BLOOM_MASK;
    if ((bloomBits[b1 >>> 5] & (1 << (b1 & 31))) === 0) continue;
    const h2 =
      (Math.imul(cLast ^ (c1 << 6) ^ (len << 13), 0xc2b2ae35) ^
        Math.imul(c0 ^ (cMid << 9), 0x27d4eb2f)) >>>
      0;
    const b2 = h2 & BLOOM_MASK;
    if ((bloomBits[b2 >>> 5] & (1 << (b2 & 31))) === 0) continue;
    const id = nameIds.get(name);
    if (id !== undefined && keptNames[id] === 0) {
      keptNames[id] = 1;
      if (isLeaf[id] === 0) pending[pendingTop++] = id;
    }
  }
  const rootReadIds = tables.rootReadIds;
  for (let index = 0; index < rootReadIds.length; index++) {
    const id = rootReadIds[index];
    if (keptNames[id] === 0) {
      keptNames[id] = 1;
      if (isLeaf[id] === 0) pending[pendingTop++] = id;
    }
  }
  const nameUnitOffsets = tables.nameUnitOffsets;
  const nameUnitData = tables.nameUnitData;
  const unitReadOffsets = tables.unitReadOffsets;
  const unitReadData = tables.unitReadData;
  const unitNameOffsets = tables.unitNameOffsets;
  const unitNameData = tables.unitNameData;
  const keptUnits = new Uint8Array(unitNameOffsets.length - 1);
  while (pendingTop > 0) {
    const name = pending[--pendingTop];
    const end = nameUnitOffsets[name + 1];
    for (let position = nameUnitOffsets[name]; position < end; position++) {
      const unit = nameUnitData[position];
      if (keptUnits[unit] === 1) continue;
      keptUnits[unit] = 1;
      const readEnd = unitReadOffsets[unit + 1];
      for (let read = unitReadOffsets[unit]; read < readEnd; read++) {
        const readId = unitReadData[read];
        if (keptNames[readId] === 0) {
          keptNames[readId] = 1;
          if (isLeaf[readId] === 0) pending[pendingTop++] = readId;
        }
      }
    }
  }
  for (let unit = 0; unit < keptUnits.length; unit++) {
    if (keptUnits[unit] === 1) continue;
    const start = unitNameOffsets[unit];
    const end = unitNameOffsets[unit + 1];
    if (start === end) {
      keptUnits[unit] = 1;
      continue;
    }
    for (let position = start; position < end; position++) {
      if (keptNames[unitNameData[position]] === 1) {
        keptUnits[unit] = 1;
        break;
      }
    }
  }
  return keptUnits;
};

export const LAZY_LEVELS = Symbol("lazyLevels");

const createLazyViewLevels = (
  source: readonly (OperatorLevels | undefined)[],
  positions: Int32Array,
): (OperatorLevels | undefined)[] => {
  const cache: (OperatorLevels | undefined)[] = Array.from({ length: positions.length });
  const isDecoded = new Uint8Array(positions.length);
  return new Proxy(cache, {
    get(target, property, receiver) {
      if (property === LAZY_LEVELS) return true;
      if (typeof property === "string") {
        const index = Number(property);
        if (Number.isInteger(index) && index >= 0 && index < target.length) {
          if (isDecoded[index] === 0) {
            isDecoded[index] = 1;
            target[index] = source[positions[index]];
          }
          return target[index];
        }
      }
      return Reflect.get(target, property, receiver);
    },
  });
};

export const createModuleView = (prepared: PreparedModule) => {
  const tables = prepared.viewTables ?? getViewTables(prepared);
  const isStoodIn = tables.isStoodIn;
  const lineUnits = tables.lineUnits;
  const standIns = new Map<Definition, Definition>(
    prepared.module.definitions.flatMap((definition) =>
      definition.kind === "Operator" && isStoodIn[lineUnits[definition.location.line - 1]] === 1
        ? [[definition, withBody(definition, STAND_IN_BODY)]]
        : [],
    ),
  );
  const getStandIn = (definition: Definition) => standIns.get(definition) ?? definition;
  const module: Module = {
    ...prepared.module,
    definitions: prepared.module.definitions.map(getStandIn),
    units: prepared.module.units.map((unit) =>
      unit.kind === "Definition" ? { ...unit, definition: getStandIn(unit.definition) } : unit,
    ),
  };
  const unitTextsInOrder = tables.unitTextsInOrder;
  const allTexts = prepared.texts ?? {
    parsed: (unitTextsInOrder ?? []).flatMap((texts) => texts.parsed),
    strings: (unitTextsInOrder ?? []).flatMap((texts) => texts.strings),
  };
  const values = prepared.values ?? new Map<Definition, Value>();
  const unitTokenStarts = tables.unitTokenStarts;
  let splitUnits: { texts: string[]; blanks: string[] } | undefined;
  const buildText = (keptUnits: Uint8Array) => {
    if (splitUnits === undefined) {
      const lines = prepared.text.split("\n");
      const texts: string[] = [];
      const blanks: string[] = [];
      for (let unit = 0; unit < tables.unitStarts.length; unit++) {
        const start = tables.unitStarts[unit];
        const end = tables.unitStarts[unit + 1] ?? lines.length;
        texts.push(lines.slice(start, end).join("\n"));
        blanks.push("\n".repeat(end - start - 1));
      }
      splitUnits = { texts, blanks };
    }
    const parts: string[] = [];
    parts.length = keptUnits.length;
    for (let unit = 0; unit < keptUnits.length; unit++) {
      parts[unit] = keptUnits[unit] === 1 ? splitUnits.texts[unit] : splitUnits.blanks[unit];
    }
    return parts.join("\n");
  };
  const valueDefinitions: Definition[] = [];
  for (const definition of prepared.module.definitions) {
    if (values.has(definition)) valueDefinitions.push(definition);
  }
  const getValues = (isKept: (location: SourceLocation) => boolean) => {
    const originals = new Map<Definition, Definition>();
    for (let index = 0; index < valueDefinitions.length; index++) {
      const definition = valueDefinitions[index];
      if (isKept(definition.location)) originals.set(getStandIn(definition), definition);
    }
    return new ViewValues(originals, values);
  };
  const facts = prepared.facts;
  const letOwners = prepared.letOwners;
  const hasValues = values.size > 0;
  const hasTokens = prepared.tokens.length > 0;
  const name = prepared.name;
  const sourceLevels = prepared.levels;
  const isLazyLevels =
    sourceLevels !== undefined && Reflect.get(sourceLevels, LAZY_LEVELS) === true;
  const hasLetInstances = prepared.hasLetInstances;
  const hasRuntimeVariables = prepared.hasRuntimeVariables;
  let bloomBits: Uint32Array | undefined;
  return (names: readonly string[], leaves: readonly string[] = []): PreparedModule => {
    const keptUnits = getKeptUnits(
      tables,
      (bloomBits ??= buildNameBloom(tables.nameIds)),
      names,
      leaves,
    );
    const isKept = (location: SourceLocation) => keptUnits[lineUnits[location.line - 1]] === 1;
    const tokens: Token[] = [];
    if (hasTokens) {
      for (let unit = 0; unit < keptUnits.length; unit++) {
        if (keptUnits[unit] === 0 || isStoodIn[unit] === 1) continue;
        const sourceTokens = prepared.tokens;
        const end = unitTokenStarts[unit + 1];
        for (let index = unitTokenStarts[unit]; index < end; index++) {
          tokens.push(sourceTokens[index]);
        }
      }
    }
    let levels: (OperatorLevels | undefined)[] | undefined;
    if (sourceLevels !== undefined) {
      const definitions = module.definitions;
      if (isLazyLevels) {
        const keptPositions: number[] = [];
        for (let position = 0; position < definitions.length; position++) {
          if (isKept(definitions[position].location)) keptPositions.push(position);
        }
        levels = createLazyViewLevels(sourceLevels, Int32Array.from(keptPositions));
      } else {
        levels = [];
        for (let position = 0; position < definitions.length; position++) {
          if (isKept(definitions[position].location)) levels.push(sourceLevels[position]);
        }
      }
    }
    const result: PreparedModule = {
      name,
      text: "",
      tokens,
      module: getModuleView(module, isKept),
      texts: hasValues
        ? allTexts
        : {
            parsed: (unitTextsInOrder ?? []).flatMap((texts, unit) =>
              keptUnits[unit] === 1 ? texts.parsed : [],
            ),
            strings: (unitTextsInOrder ?? []).flatMap((texts, unit) =>
              keptUnits[unit] === 1 ? texts.strings : [],
            ),
          },
      levels,
      values: getValues(isKept),
      facts,
      letOwners,
      hasLetInstances,
      hasRuntimeVariables,
    };
    let builtText: string | undefined;
    Object.defineProperty(result, "text", {
      enumerable: true,
      configurable: true,
      get: () => (builtText ??= buildText(keptUnits)),
    });
    return result;
  };
};
