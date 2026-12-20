import type { CachedFactsImage } from "../../dependencies";
import { TlaError } from "../../errors";
import {
  buildTreeNameIndex,
  CODE_KINDS,
  createLazyArrayProxy,
  type TreeNameIndex,
} from "../../lazy-body";
import { buildUniqueStringIndex, hashUniqueString, type LazyStringList } from "../../values";
import type { CodeRows } from "./code-store";
import type { ShippedLayout } from "./code-tree";
import type { ResolutionFailure } from "./resolve";
import type { ProgramRegion } from "./specialize";

declare const __TLA_TS_BUILD_ID__: string | undefined;

export const UNIT_FORMAT_VERSION = 15;
const BUILD_ID = typeof __TLA_TS_BUILD_ID__ === "string" ? __TLA_TS_BUILD_ID__ : "";
const UNIT_MAGIC = 0x31554c54; // "TLU1" little-endian
const META_MAGIC = 0x314d4c54; // "TLM1" little-endian
const PROG_MAGIC = 0x31504c54; // "TLP1" little-endian
const FACTS_MAGIC = 0x31464c54; // "TLF1" little-endian
const FRAG_MAGIC = 0x314a4c54; // "TLJ1" little-endian
const STARTUP_MAGIC = 0x31534c54; // "TLS1" little-endian

export interface ParsedFileSpecifier {
  readonly text: string;
  readonly isRequire: boolean;
}

export interface ParsedFileMeta {
  readonly resolvedKind: "commonjs" | "module";
  readonly hasModuleSyntax: boolean;
  readonly isPruned: boolean;
  readonly transpiledTextLength: number;
  readonly specifiers: readonly ParsedFileSpecifier[];
  readonly isProcessDeclared: boolean;
  readonly hasEvalOrFunction: boolean;
  readonly hasTimeZoneWord: boolean;
  readonly hasProcessWord: boolean;
  readonly hasTimerValue: boolean;
  readonly builtinModuleIds: readonly string[];
  readonly isNamingEventTarget: boolean;
  readonly hasCjsAnalysis: boolean;
  readonly cjsExports: readonly string[];
  readonly cjsReexports: readonly string[];
  readonly envReads: readonly (readonly [string, string | undefined])[];
}

export interface CompiledFileUnit {
  readonly rows: CodeRows;
  readonly uniqueTextFlags: Uint8Array;
  readonly definitions: Int32Array;
  readonly sourceTextDef: number;
  readonly codeDefs: Int32Array;
  readonly loopBodies: Int32Array;
  readonly bodyNodes: Int32Array;
  readonly instantiationNodes: Int32Array;
  readonly runtimeNamedClasses: Int32Array;
  readonly emptyFunctionCodeLocalNumbers: Int32Array;
  readonly templatesCount: number;
  readonly usesSiteBase: boolean;
  readonly moduleDeclarationsName: string;
  readonly isAsync: boolean;
  readonly usesDynamicImport: boolean;
  readonly words: readonly string[];
  readonly identifiers: readonly string[];
  readonly scanNames: readonly string[];
  readonly scanOcc: Int32Array;
  readonly scanFlags: Uint8Array;
  readonly usedDeclaredNames: readonly string[];
  readonly usedUndeclaredNames: readonly string[];
  readonly checkedEscapingTrue: readonly string[];
  readonly checkedEscapingFalse: readonly string[];
  readonly checkedOccSingle: readonly string[];
  readonly checkedOccMulti: readonly string[];
  readonly envReads: readonly (readonly [string, string | undefined])[];
}

interface NodeBuiltins {
  crypto: typeof import("node:crypto");
  fs: typeof import("node:fs");
  os: typeof import("node:os");
  path: typeof import("node:path");
}

let cachedBuiltins: NodeBuiltins | null | undefined;

const getNodeBuiltins = (): NodeBuiltins | undefined => {
  if (cachedBuiltins !== undefined) return cachedBuiltins ?? undefined;
  const getBuiltin = (
    globalThis.process as
      | (NodeJS.Process & { getBuiltinModule?: (id: string) => unknown })
      | undefined
  )?.getBuiltinModule;
  if (typeof getBuiltin !== "function") {
    cachedBuiltins = null;
    return undefined;
  }
  try {
    const crypto = getBuiltin("node:crypto") as typeof import("node:crypto") | undefined;
    const fs = getBuiltin("node:fs") as typeof import("node:fs") | undefined;
    const os = getBuiltin("node:os") as typeof import("node:os") | undefined;
    const path = getBuiltin("node:path") as typeof import("node:path") | undefined;
    if (crypto === undefined || fs === undefined || os === undefined || path === undefined) {
      cachedBuiltins = null;
      return undefined;
    }
    cachedBuiltins = { crypto, fs, os, path };
    return cachedBuiltins;
  } catch {
    cachedBuiltins = null;
    return undefined;
  }
};

export const areModuleUnitsEnabled = (): boolean =>
  globalThis.process?.env?.TLA_TS_NO_MODULE_UNITS !== "1";

export const isDiskUnitCacheEnabled = (): boolean =>
  areModuleUnitsEnabled() && getDiskBuiltins() !== undefined;

const getDiskBuiltins = () => (BUILD_ID === "" ? undefined : getNodeBuiltins());

const getUnitDir = (builtins: NodeBuiltins): string => {
  const override = globalThis.process?.env?.TLA_TS_UNIT_DIR;
  return builtins.path.join(
    override !== undefined && override !== ""
      ? override
      : builtins.path.join(builtins.os.tmpdir(), "tla-ts-units", `v${UNIT_FORMAT_VERSION}`),
    BUILD_ID,
  );
};

let ensuredDir: string | undefined;

const ensureDir = (builtins: NodeBuiltins, dir: string): boolean => {
  if (ensuredDir === dir) return true;
  try {
    builtins.fs.mkdirSync(dir, { recursive: true });
    ensuredDir = dir;
    return true;
  } catch {
    return false;
  }
};

export const hashString = (text: string): string => {
  const builtins = getNodeBuiltins();
  if (builtins !== undefined) {
    return builtins.crypto.createHash("sha256").update(text).digest("hex");
  }
  // Fallback 128-bit FNV-1a pair for non-Node environments.
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    const c = BigInt(text.charCodeAt(i));
    h1 = ((h1 ^ c) * prime) & mask;
    h2 = ((h2 ^ (c + BigInt(i))) * prime) & mask;
  }
  return `${h1.toString(16).padStart(16, "0")}${h2.toString(16).padStart(16, "0")}`;
};

const globalsHashCache = new WeakMap<ReadonlySet<string>, string>();

export const getGlobalsHash = (globals: ReadonlySet<string>): string => {
  const found = globalsHashCache.get(globals);
  if (found !== undefined) return found;
  const hash = hashString([...globals].toSorted().join("\0"));
  globalsHashCache.set(globals, hash);
  return hash;
};

export const computeFileMetaKey = (
  formatHint: "commonjs" | "module" | "auto",
  path: string,
  rawTextHash: string,
  nodeEnv: string,
): string =>
  hashString(`meta\0${UNIT_FORMAT_VERSION}\0${formatHint}\0${path}\0${rawTextHash}\0${nodeEnv}`);

export interface UnitKeyInput {
  readonly moduleKey: string;
  readonly kind: "commonjs" | "module" | "json";
  readonly path: string;
  readonly rawTextHash: string;
  readonly isRejected: boolean;
  readonly hasFrameLocals: boolean;
  readonly isProcessNode: boolean;
  readonly nodeEnv: string;
  readonly globalsHash: string;
  readonly targets: readonly (readonly [string, number])[];
  readonly facadeModuleId: number;
  readonly names: readonly string[];
  readonly failures: readonly (readonly [string, ResolutionFailure])[];
  readonly exportNames: readonly string[];
  readonly missingRequires: readonly string[];
  readonly jsonValid: boolean;
}

export const computeUnitKey = (input: UnitKeyInput): string => {
  const parts: string[] = [
    "unit",
    String(UNIT_FORMAT_VERSION),
    input.moduleKey,
    input.kind,
    input.path,
    input.rawTextHash,
    input.isRejected ? "1" : "0",
    input.hasFrameLocals ? "1" : "0",
    input.isProcessNode ? "1" : "0",
    input.nodeEnv,
    input.globalsHash,
    String(input.facadeModuleId),
    input.jsonValid ? "1" : "0",
    String(input.targets.length),
  ];
  for (let i = 0; i < input.targets.length; i++) {
    parts.push(input.targets[i][0], String(input.targets[i][1]));
  }
  parts.push(String(input.names.length));
  for (let i = 0; i < input.names.length; i++) parts.push(input.names[i]);
  parts.push(String(input.failures.length));
  for (let i = 0; i < input.failures.length; i++) {
    const [spec, f] = input.failures[i];
    parts.push(spec, f.name, f.code, f.message, f.url ?? "");
  }
  parts.push(String(input.exportNames.length));
  for (let i = 0; i < input.exportNames.length; i++) parts.push(input.exportNames[i]);
  parts.push(String(input.missingRequires.length));
  for (let i = 0; i < input.missingRequires.length; i++) parts.push(input.missingRequires[i]);
  return hashString(parts.join("\0"));
};

// ---- Flat binary encoding / decoding ----

const align4 = (n: number) => (n + 3) & ~3;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const encodeUtf8 = (text: string): Uint8Array =>
  typeof Buffer !== "undefined" ? Buffer.from(text, "utf8") : textEncoder.encode(text);

const decodeUtf8 = (buf: Uint8Array, offset: number, length: number): string =>
  typeof Buffer !== "undefined"
    ? Buffer.from(buf.buffer, buf.byteOffset + offset, length).toString("utf8")
    : textDecoder.decode(buf.subarray(offset, offset + length));

const decodeUtf16Le = (buf: Uint8Array, offset: number, length: number): string => {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(buf.buffer, buf.byteOffset + offset, length).toString("utf16le");
  }
  const codes = new Uint16Array(length >> 1);
  for (let i = 0; i < codes.length; i++) {
    codes[i] = buf[offset + i * 2] | (buf[offset + i * 2 + 1] << 8);
  }
  const chunks: string[] = [];
  for (let i = 0; i < codes.length; i += 32768) {
    chunks.push(String.fromCharCode(...codes.subarray(i, i + 32768)));
  }
  return chunks.join("");
};

const encodeIndexedStringBlob = (
  texts: readonly string[],
): { isUtf16: boolean; blob: Uint8Array; offsets: Int32Array } => {
  const count = texts.length;
  const offsets = new Int32Array(count + 1);
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = cursor;
    cursor += texts[i].length;
  }
  offsets[count] = cursor;
  const big = texts.join("");
  const isUtf16 = !big.isWellFormed();
  let blob: Uint8Array;
  if (isUtf16) {
    const out = new Uint8Array(big.length * 2);
    for (let i = 0; i < big.length; i++) {
      const code = big.charCodeAt(i);
      out[i * 2] = code & 0xff;
      out[i * 2 + 1] = code >> 8;
    }
    blob = out;
  } else {
    blob = encodeUtf8(big);
  }
  return { isUtf16, blob, offsets };
};

const encodeStringGroupsIndexed = (
  groups: readonly (readonly string[])[],
): { isUtf16: boolean; blob: Uint8Array; offsets: Int32Array; groupCounts: Int32Array } => {
  let totalStrings = 0;
  for (let g = 0; g < groups.length; g++) totalStrings += groups[g].length;
  const groupCounts = new Int32Array(groups.length);
  const offsets = new Int32Array(totalStrings + 1);
  const all: string[] = [];
  let idx = 0;
  let charPos = 0;
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    groupCounts[g] = group.length;
    for (let i = 0; i < group.length; i++) {
      const s = group[i];
      offsets[idx++] = charPos;
      charPos += s.length;
      all.push(s);
    }
  }
  offsets[idx] = charPos;
  const big = all.join("");
  const isUtf16 = !big.isWellFormed();
  let blob: Uint8Array;
  if (isUtf16) {
    const out = new Uint8Array(big.length * 2);
    for (let i = 0; i < big.length; i++) {
      const code = big.charCodeAt(i);
      out[i * 2] = code & 0xff;
      out[i * 2 + 1] = code >> 8;
    }
    blob = out;
  } else {
    blob = encodeUtf8(big);
  }
  return { isUtf16, blob, offsets, groupCounts };
};

const encodeStringGroups = (
  groups: readonly (readonly string[])[],
): { isUtf16: boolean; blob: Uint8Array; lengths: Int32Array; groupCounts: Int32Array } => {
  let totalStrings = 0;
  for (let g = 0; g < groups.length; g++) totalStrings += groups[g].length;
  const groupCounts = new Int32Array(groups.length);
  const lengths = new Int32Array(totalStrings);
  const all: string[] = [];
  let idx = 0;
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    groupCounts[g] = group.length;
    for (let i = 0; i < group.length; i++) {
      const s = group[i];
      lengths[idx++] = s.length;
      all.push(s);
    }
  }
  const big = all.join("");
  const isUtf16 = !big.isWellFormed();
  let blob: Uint8Array;
  if (isUtf16) {
    const out = new Uint8Array(big.length * 2);
    for (let i = 0; i < big.length; i++) {
      const code = big.charCodeAt(i);
      out[i * 2] = code & 0xff;
      out[i * 2 + 1] = code >> 8;
    }
    blob = out;
  } else {
    blob = encodeUtf8(big);
  }
  return { isUtf16, blob, lengths, groupCounts };
};

const decodeStringGroups = (
  buf: Uint8Array,
  offset: number,
  groupCount: number,
  totalStrings: number,
  blobByteLength: number,
  isUtf16: boolean,
): { groups: string[][]; nextOffset: number } => {
  let pos = align4(offset);
  const groupCounts = readInt32Slice(buf, pos, groupCount);
  pos += groupCount * 4;
  const lengths = readInt32Slice(buf, pos, totalStrings);
  pos += totalStrings * 4;
  const big = isUtf16
    ? decodeUtf16Le(buf, pos, blobByteLength)
    : decodeUtf8(buf, pos, blobByteLength);
  pos = align4(pos + blobByteLength);
  const groups: string[][] = new Array(groupCount);
  let lenIdx = 0;
  let strPos = 0;
  for (let g = 0; g < groupCount; g++) {
    const count = groupCounts[g];
    const arr: string[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const len = lengths[lenIdx++];
      arr[i] = big.slice(strPos, strPos + len);
      strPos += len;
    }
    groups[g] = arr;
  }
  return { groups, nextOffset: pos };
};

const readUint8Slice = (buf: Uint8Array, offset: number, length: number): Uint8Array =>
  buf.subarray(offset, offset + length);

const readUint16Slice = (buf: Uint8Array, offset: number, length: number): Uint16Array => {
  const byteOffset = buf.byteOffset + offset;
  if ((byteOffset & 1) === 0) return new Uint16Array(buf.buffer, byteOffset, length);
  const copy = new Uint8Array(length * 2);
  copy.set(buf.subarray(offset, offset + length * 2));
  return new Uint16Array(copy.buffer);
};

const readInt32Slice = (buf: Uint8Array, offset: number, length: number): Int32Array => {
  const byteOffset = buf.byteOffset + offset;
  if ((byteOffset & 3) === 0) return new Int32Array(buf.buffer, byteOffset, length);
  const copy = new Uint8Array(length * 4);
  copy.set(buf.subarray(offset, offset + length * 4));
  return new Int32Array(copy.buffer);
};

const readFloat64Slice = (buf: Uint8Array, offset: number, length: number): Float64Array => {
  const byteOffset = buf.byteOffset + offset;
  if ((byteOffset & 7) === 0) return new Float64Array(buf.buffer, byteOffset, length);
  const copy = new Uint8Array(length * 8);
  copy.set(buf.subarray(offset, offset + length * 8));
  return new Float64Array(copy.buffer);
};

export const encodeCompiledFileUnit = (unit: CompiledFileUnit): Uint8Array => {
  const envNames: string[] = [];
  const envValues: string[] = [];
  const envPresent = new Uint8Array(unit.envReads.length);
  for (let i = 0; i < unit.envReads.length; i++) {
    envNames.push(unit.envReads[i][0]);
    const val = unit.envReads[i][1];
    if (val !== undefined) {
      envPresent[i] = 1;
      envValues.push(val);
    } else {
      envValues.push("");
    }
  }
  const stringGroups: readonly (readonly string[])[] = [
    unit.rows.texts,
    unit.words,
    unit.identifiers,
    unit.scanNames,
    unit.usedDeclaredNames,
    unit.usedUndeclaredNames,
    unit.checkedEscapingTrue,
    unit.checkedEscapingFalse,
    unit.checkedOccSingle,
    unit.checkedOccMulti,
    envNames,
    envValues,
    [unit.moduleDeclarationsName],
  ];
  const encodedStrings = encodeStringGroups(stringGroups);
  const nodeCount = unit.rows.kinds.length;
  const opCount = unit.rows.operands.length;

  // Header: 20 x int32 = 80 bytes
  const headerBytes = 20 * 4;
  let totalBytes = headerBytes;
  totalBytes = align4(totalBytes + nodeCount); // kinds
  totalBytes = align4(totalBytes + nodeCount * 2); // placements
  totalBytes += nodeCount * 4 * 3; // names, firsts, counts
  totalBytes += opCount * 4; // operands
  totalBytes += unit.definitions.length * 4;
  totalBytes += unit.codeDefs.length * 4;
  totalBytes += unit.loopBodies.length * 4;
  totalBytes += unit.bodyNodes.length * 4;
  totalBytes += unit.instantiationNodes.length * 4;
  totalBytes += unit.runtimeNamedClasses.length * 4;
  totalBytes += unit.emptyFunctionCodeLocalNumbers.length * 4;
  totalBytes += unit.scanOcc.length * 4;
  totalBytes = align4(totalBytes + unit.scanFlags.length);
  totalBytes = align4(totalBytes + unit.uniqueTextFlags.length);
  totalBytes = align4(totalBytes + envPresent.length);
  totalBytes += encodedStrings.groupCounts.length * 4;
  totalBytes += encodedStrings.lengths.length * 4;
  totalBytes = align4(totalBytes + encodedStrings.blob.byteLength);

  const out = new Uint8Array(totalBytes);
  const header = new Int32Array(out.buffer, out.byteOffset, 20);
  const flags =
    (unit.usesSiteBase ? 1 : 0) |
    (unit.isAsync ? 2 : 0) |
    (unit.usesDynamicImport ? 4 : 0) |
    (encodedStrings.isUtf16 ? 8 : 0) |
    (unit.rows.hasNonTlcNumber ? 16 : 0);
  header[0] = UNIT_MAGIC;
  header[1] = UNIT_FORMAT_VERSION;
  header[2] = flags;
  header[3] = nodeCount;
  header[4] = opCount;
  header[5] = unit.definitions.length;
  header[6] = unit.sourceTextDef;
  header[7] = unit.codeDefs.length;
  header[8] = unit.loopBodies.length;
  header[9] = unit.bodyNodes.length;
  header[10] = unit.instantiationNodes.length;
  header[11] = unit.runtimeNamedClasses.length;
  header[12] = unit.emptyFunctionCodeLocalNumbers.length;
  header[13] = unit.templatesCount;
  header[14] = unit.scanOcc.length;
  header[15] = envPresent.length;
  header[16] = unit.uniqueTextFlags.length;
  header[17] = encodedStrings.lengths.length;
  header[18] = encodedStrings.blob.byteLength;
  header[19] = totalBytes;

  let pos = headerBytes;
  const writeU8 = (arr: Uint8Array) => {
    out.set(arr, pos);
    pos = align4(pos + arr.byteLength);
  };
  const writeU16 = (arr: Uint16Array) => {
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), pos);
    pos = align4(pos + arr.byteLength);
  };
  const writeI32 = (arr: Int32Array) => {
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), pos);
    pos += arr.byteLength;
  };

  writeU8(unit.rows.kinds);
  writeU16(unit.rows.placements);
  writeI32(unit.rows.names);
  writeI32(unit.rows.firsts);
  writeI32(unit.rows.counts);
  writeI32(unit.rows.operands);
  writeI32(unit.definitions);
  writeI32(unit.codeDefs);
  writeI32(unit.loopBodies);
  writeI32(unit.bodyNodes);
  writeI32(unit.instantiationNodes);
  writeI32(unit.runtimeNamedClasses);
  writeI32(unit.emptyFunctionCodeLocalNumbers);
  writeI32(unit.scanOcc);
  writeU8(unit.scanFlags);
  writeU8(unit.uniqueTextFlags);
  writeU8(envPresent);
  writeI32(encodedStrings.groupCounts);
  writeI32(encodedStrings.lengths);
  writeU8(encodedStrings.blob);

  return out;
};

export const decodeCompiledFileUnit = (buf: Uint8Array): CompiledFileUnit | undefined => {
  if (buf.byteLength < 80) return undefined;
  const header = readInt32Slice(buf, 0, 20);
  if (header[0] !== UNIT_MAGIC || header[1] !== UNIT_FORMAT_VERSION) return undefined;
  if (header[19] !== buf.byteLength) return undefined;
  const flags = header[2];
  const nodeCount = header[3];
  const opCount = header[4];
  const defsLen = header[5];
  const sourceTextDef = header[6];
  const codeDefsLen = header[7];
  const loopBodiesLen = header[8];
  const bodyNodesLen = header[9];
  const instNodesLen = header[10];
  const runtimeClassesLen = header[11];
  const emptyFuncsLen = header[12];
  const templatesCount = header[13];
  const scanLen = header[14];
  const envLen = header[15];
  const uniqueFlagsLen = header[16];
  const groupCount = 13;
  const totalStrings = header[17];
  const blobByteLength = header[18];

  let pos = 80;
  const kinds = readUint8Slice(buf, pos, nodeCount);
  pos = align4(pos + nodeCount);
  const placements = readUint16Slice(buf, pos, nodeCount);
  pos = align4(pos + nodeCount * 2);
  const names = readInt32Slice(buf, pos, nodeCount);
  pos += nodeCount * 4;
  const firsts = readInt32Slice(buf, pos, nodeCount);
  pos += nodeCount * 4;
  const counts = readInt32Slice(buf, pos, nodeCount);
  pos += nodeCount * 4;
  const operands = readInt32Slice(buf, pos, opCount);
  pos += opCount * 4;
  const definitions = readInt32Slice(buf, pos, defsLen);
  pos += defsLen * 4;
  const codeDefs = readInt32Slice(buf, pos, codeDefsLen);
  pos += codeDefsLen * 4;
  const loopBodies = readInt32Slice(buf, pos, loopBodiesLen);
  pos += loopBodiesLen * 4;
  const bodyNodes = readInt32Slice(buf, pos, bodyNodesLen);
  pos += bodyNodesLen * 4;
  const instantiationNodes = readInt32Slice(buf, pos, instNodesLen);
  pos += instNodesLen * 4;
  const runtimeNamedClasses = readInt32Slice(buf, pos, runtimeClassesLen);
  pos += runtimeClassesLen * 4;
  const emptyFunctionCodeLocalNumbers = readInt32Slice(buf, pos, emptyFuncsLen);
  pos += emptyFuncsLen * 4;
  const scanOcc = readInt32Slice(buf, pos, scanLen);
  pos += scanLen * 4;
  const scanFlags = readUint8Slice(buf, pos, scanLen);
  pos = align4(pos + scanLen);
  const uniqueTextFlags = readUint8Slice(buf, pos, uniqueFlagsLen);
  pos = align4(pos + uniqueFlagsLen);
  const envPresent = readUint8Slice(buf, pos, envLen);
  pos = align4(pos + envLen);

  const decoded = decodeStringGroups(
    buf,
    pos,
    groupCount,
    totalStrings,
    blobByteLength,
    (flags & 8) !== 0,
  );
  if (decoded.nextOffset !== buf.byteLength || decoded.groups.length !== 13) return undefined;
  const [
    texts,
    words,
    identifiers,
    scanNames,
    usedDeclaredNames,
    usedUndeclaredNames,
    checkedEscapingTrue,
    checkedEscapingFalse,
    checkedOccSingle,
    checkedOccMulti,
    envNames,
    envValues,
    moduleDeclArr,
  ] = decoded.groups;

  const envReads: [string, string | undefined][] = new Array(envLen);
  for (let i = 0; i < envLen; i++) {
    envReads[i] = [envNames[i], envPresent[i] === 1 ? envValues[i] : undefined];
  }

  return {
    rows: {
      kinds,
      placements,
      names,
      firsts,
      counts,
      operands,
      texts,
      hasNonTlcNumber: (flags & 16) !== 0,
    },
    uniqueTextFlags,
    definitions,
    sourceTextDef,
    codeDefs,
    loopBodies,
    bodyNodes,
    instantiationNodes,
    runtimeNamedClasses,
    emptyFunctionCodeLocalNumbers,
    templatesCount,
    usesSiteBase: (flags & 1) !== 0,
    isAsync: (flags & 2) !== 0,
    usesDynamicImport: (flags & 4) !== 0,
    moduleDeclarationsName: moduleDeclArr[0] ?? "",
    words,
    identifiers,
    scanNames,
    scanOcc,
    scanFlags,
    usedDeclaredNames,
    usedUndeclaredNames,
    checkedEscapingTrue,
    checkedEscapingFalse,
    checkedOccSingle,
    checkedOccMulti,
    envReads,
  };
};

export const encodeParsedFileMeta = (meta: ParsedFileMeta): Uint8Array => {
  const specTexts = meta.specifiers.map((s) => s.text);
  const specFlags = new Uint8Array(meta.specifiers.length);
  for (let i = 0; i < meta.specifiers.length; i++) {
    specFlags[i] = meta.specifiers[i].isRequire ? 1 : 0;
  }
  const envNames: string[] = [];
  const envValues: string[] = [];
  const envPresent = new Uint8Array(meta.envReads.length);
  for (let i = 0; i < meta.envReads.length; i++) {
    envNames.push(meta.envReads[i][0]);
    const val = meta.envReads[i][1];
    envPresent[i] = val === undefined ? 0 : 1;
    envValues.push(val ?? "");
  }
  const encoded = encodeStringGroups([
    specTexts,
    meta.builtinModuleIds,
    meta.cjsExports,
    meta.cjsReexports,
    envNames,
    envValues,
  ]);
  const headerBytes = 10 * 4;
  let totalBytes = headerBytes;
  totalBytes = align4(totalBytes + specFlags.length);
  totalBytes = align4(totalBytes + envPresent.length);
  totalBytes += encoded.groupCounts.length * 4;
  totalBytes += encoded.lengths.length * 4;
  totalBytes = align4(totalBytes + encoded.blob.byteLength);

  const out = new Uint8Array(totalBytes);
  const header = new Int32Array(out.buffer, out.byteOffset, 10);
  const flags =
    (meta.isProcessDeclared ? 1 : 0) |
    (meta.hasEvalOrFunction ? 2 : 0) |
    (meta.hasTimeZoneWord ? 4 : 0) |
    (meta.hasProcessWord ? 8 : 0) |
    (meta.hasTimerValue ? 16 : 0) |
    (meta.isNamingEventTarget ? 32 : 0) |
    (encoded.isUtf16 ? 64 : 0) |
    (meta.hasCjsAnalysis ? 128 : 0) |
    (meta.resolvedKind === "module" ? 256 : 0) |
    (meta.hasModuleSyntax ? 512 : 0) |
    (meta.isPruned ? 1024 : 0);
  header[0] = META_MAGIC;
  header[1] = UNIT_FORMAT_VERSION;
  header[2] = flags;
  header[3] = meta.transpiledTextLength;
  header[4] = specFlags.length;
  header[5] = encoded.groupCounts.length;
  header[6] = encoded.lengths.length;
  header[7] = encoded.blob.byteLength;
  header[8] = totalBytes;
  header[9] = envPresent.length;

  let pos = headerBytes;
  out.set(specFlags, pos);
  pos = align4(pos + specFlags.length);
  out.set(envPresent, pos);
  pos = align4(pos + envPresent.length);
  out.set(
    new Uint8Array(
      encoded.groupCounts.buffer,
      encoded.groupCounts.byteOffset,
      encoded.groupCounts.byteLength,
    ),
    pos,
  );
  pos += encoded.groupCounts.byteLength;
  out.set(
    new Uint8Array(encoded.lengths.buffer, encoded.lengths.byteOffset, encoded.lengths.byteLength),
    pos,
  );
  pos += encoded.lengths.byteLength;
  out.set(encoded.blob, pos);
  return out;
};

export const decodeParsedFileMeta = (buf: Uint8Array): ParsedFileMeta | undefined => {
  if (buf.byteLength < 40) return undefined;
  const header = readInt32Slice(buf, 0, 10);
  if (header[0] !== META_MAGIC || header[1] !== UNIT_FORMAT_VERSION) return undefined;
  if (header[8] !== buf.byteLength) return undefined;
  const flags = header[2];
  const transpiledTextLength = header[3];
  const specLen = header[4];
  const groupCount = header[5];
  const totalStrings = header[6];
  const blobByteLength = header[7];
  const envLen = header[9];

  let pos = 40;
  const specFlags = readUint8Slice(buf, pos, specLen);
  pos = align4(pos + specLen);
  const envPresent = readUint8Slice(buf, pos, envLen);
  pos = align4(pos + envLen);
  const decoded = decodeStringGroups(
    buf,
    pos,
    groupCount,
    totalStrings,
    blobByteLength,
    (flags & 64) !== 0,
  );
  if (decoded.nextOffset !== buf.byteLength || decoded.groups.length !== 6) return undefined;
  const [specTexts, builtinModuleIds, cjsExports, cjsReexports, envNames, envValues] =
    decoded.groups;
  if (envNames.length !== envLen || envValues.length !== envLen) return undefined;
  const specifiers: ParsedFileSpecifier[] = new Array(specLen);
  for (let i = 0; i < specLen; i++) {
    specifiers[i] = { text: specTexts[i], isRequire: specFlags[i] === 1 };
  }
  const envReads: (readonly [string, string | undefined])[] = new Array(envLen);
  for (let i = 0; i < envLen; i++) {
    envReads[i] = [envNames[i], envPresent[i] === 1 ? envValues[i] : undefined];
  }
  return {
    resolvedKind: (flags & 256) !== 0 ? "module" : "commonjs",
    hasModuleSyntax: (flags & 512) !== 0,
    isPruned: (flags & 1024) !== 0,
    transpiledTextLength,
    specifiers,
    isProcessDeclared: (flags & 1) !== 0,
    hasEvalOrFunction: (flags & 2) !== 0,
    hasTimeZoneWord: (flags & 4) !== 0,
    hasProcessWord: (flags & 8) !== 0,
    hasTimerValue: (flags & 16) !== 0,
    isNamingEventTarget: (flags & 32) !== 0,
    hasCjsAnalysis: (flags & 128) !== 0,
    builtinModuleIds,
    cjsExports,
    cjsReexports,
    envReads,
  };
};

// ---- Immutable content-addressed memory + disk store ----

const MAX_MEMORY_UNITS = 256;
const MAX_MEMORY_META = 512;
const memoryUnits = new Map<string, CompiledFileUnit>();
const memoryMeta = new Map<string, ParsedFileMeta>();

const writeAtomic = (builtins: NodeBuiltins, filePath: string, data: Uint8Array) => {
  const tmpPath = `${filePath}.${globalThis.process?.pid ?? 0}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    builtins.fs.writeFileSync(tmpPath, data);
    builtins.fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      builtins.fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
  }
};

export const loadCompiledFileUnit = (key: string): CompiledFileUnit | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const inMemory = memoryUnits.get(key);
  if (inMemory !== undefined) {
    memoryUnits.delete(key);
    memoryUnits.set(key, inMemory);
    return inMemory;
  }
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tlu`);
  try {
    const raw = builtins.fs.readFileSync(filePath);
    const unit = decodeCompiledFileUnit(raw);
    if (unit === undefined) return undefined;
    if (memoryUnits.size >= MAX_MEMORY_UNITS) {
      const oldest = memoryUnits.keys().next().value;
      if (oldest !== undefined) memoryUnits.delete(oldest);
    }
    memoryUnits.set(key, unit);
    return unit;
  } catch {
    return undefined;
  }
};

export const saveCompiledFileUnit = (key: string, unit: CompiledFileUnit): void => {
  if (!areModuleUnitsEnabled()) return;
  if (memoryUnits.has(key)) {
    memoryUnits.delete(key);
  } else if (memoryUnits.size >= MAX_MEMORY_UNITS) {
    const oldest = memoryUnits.keys().next().value;
    if (oldest !== undefined) memoryUnits.delete(oldest);
  }
  memoryUnits.set(key, unit);
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tlu`);
  try {
    if (builtins.fs.existsSync(filePath)) return;
    writeAtomic(builtins, filePath, encodeCompiledFileUnit(unit));
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

export const loadParsedFileMeta = (key: string): ParsedFileMeta | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const inMemory = memoryMeta.get(key);
  if (inMemory !== undefined) return inMemory;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tlm`);
  try {
    const raw = builtins.fs.readFileSync(filePath);
    const meta = decodeParsedFileMeta(raw);
    if (meta === undefined) return undefined;
    if (memoryMeta.size >= MAX_MEMORY_META) {
      const oldest = memoryMeta.keys().next().value;
      if (oldest !== undefined) memoryMeta.delete(oldest);
    }
    memoryMeta.set(key, meta);
    return meta;
  } catch {
    return undefined;
  }
};

export const saveParsedFileMeta = (key: string, meta: ParsedFileMeta): void => {
  if (!areModuleUnitsEnabled()) return;
  if (memoryMeta.size >= MAX_MEMORY_META) {
    const oldest = memoryMeta.keys().next().value;
    if (oldest !== undefined) memoryMeta.delete(oldest);
  }
  memoryMeta.set(key, meta);
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tlm`);
  try {
    if (builtins.fs.existsSync(filePath)) return;
    writeAtomic(builtins, filePath, encodeParsedFileMeta(meta));
  } catch {
    // Best-effort immutable store.
  }
};

export interface LazyProgramBody {
  readonly rows: CodeRows;
  readonly parts: readonly (string | number)[];
  readonly shipped: ShippedLayout;
}

export interface LazyProgramHeader {
  readonly treeCount: number;
  readonly hasNonTlcNumber: boolean;
  readonly hasLetInstances: boolean;
  readonly simpleCheckFlags: number;
  readonly stringParts: readonly string[];
  readonly recordFields: string[];
  readonly rowTexts: string[];
  readonly treeNameTextIds: Int32Array;
  readonly treeArities: Uint8Array;
  readonly extraDefTreeBreaks: Int32Array;
  readonly extraUnitTreeBreaks: Int32Array;
  readonly loadBody: () => LazyProgramBody;
  readonly applyHostProcessPatch: (oldPart: string, newPart: string) => void;
}

export interface CompiledProgramImage {
  readonly rows: CodeRows;
  readonly parts: readonly (string | number)[];
  readonly shipped: ShippedLayout;
  readonly texts: {
    readonly parsed: string[];
    readonly strings: string[];
    readonly parsedIndex?: Int32Array;
    readonly stringsIndex?: Int32Array;
    readonly parsedLazy?: LazyStringList;
    readonly stringsLazy?: LazyStringList;
  };
  readonly codeLength: number;
  readonly config: string;
  readonly viewNames: readonly string[];
  readonly leafNames: readonly string[];
  readonly regions: readonly ProgramRegion[];
  readonly envReads: readonly (readonly [string, string | undefined])[];
  readonly stringModuleBytes?: Uint8Array;
  readonly treeNameIndex?: TreeNameIndex;
  readonly extraDefLines?: Int32Array;
  readonly extraUnitLines?: Int32Array;
  readonly extraDefNames?: readonly string[];
  readonly lazyHeader?: LazyProgramHeader;
}

const QUALIFIED_BANG_RE = /^[A-Za-z0-9_]+(?:![A-Za-z0-9_]+)+$/;
const WHITESPACE_RE = /\s/;
const WIDE_CHAR_RE = /[^\u0000-\u007f]/;

const computeSimpleCheckFlags = (rows: CodeRows): number => {
  const texts = rows.texts;
  const textCount = texts.length;
  let hasAnyBang = false;
  let hasAnyWide = false;
  let hasAnyDeserializer = false;
  let textHasBang: Uint8Array | undefined;
  let textIsWide: Uint8Array | undefined;
  let textIsDeserializer: Uint8Array | undefined;
  for (let i = 0; i < textCount; i++) {
    const text = texts[i];
    const len = text.length;
    const bang = text.indexOf("!");
    if (bang > 0 && bang + 1 < len && QUALIFIED_BANG_RE.test(text) && !WHITESPACE_RE.test(text)) {
      hasAnyBang = true;
      textHasBang ??= new Uint8Array(textCount);
      textHasBang[i] = 1;
    }
    if (WIDE_CHAR_RE.test(text)) {
      hasAnyWide = true;
      textIsWide ??= new Uint8Array(textCount);
      textIsWide[i] = 1;
    }
    if (
      (len === 15 && text === "JsonDeserialize") ||
      (len === 17 && text === "ndJsonDeserialize")
    ) {
      hasAnyDeserializer = true;
      textIsDeserializer ??= new Uint8Array(textCount);
      textIsDeserializer[i] = 1;
    }
  }
  if (!hasAnyBang && !hasAnyWide && !hasAnyDeserializer) return 1;
  const kinds = rows.kinds;
  const names = rows.names;
  const size = kinds.length;
  let isWide = false;
  for (let node = 0; node < size; node++) {
    const kind = kinds[node];
    if (kind === CODE_KINDS.Identifier) {
      if (textHasBang !== undefined && textHasBang[names[node]] === 1) return 3;
    } else if (kind === CODE_KINDS.Apply) {
      const nameId = names[node];
      if (textHasBang !== undefined && textHasBang[nameId] === 1) return 3;
      if (textIsDeserializer !== undefined && textIsDeserializer[nameId] === 1) isWide = true;
    } else if (kind === CODE_KINDS.String) {
      if (textIsWide !== undefined && textIsWide[names[node]] === 1) isWide = true;
    }
  }
  return isWide ? 2 : 1;
};

const PROG_HEADER_BYTES = 108;

const readSliceFromFd = (
  fs: NodeBuiltins["fs"],
  fd: number,
  fileOffset: number,
  length: number,
): Uint8Array | undefined => {
  const out = new Uint8Array(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, out, done, length - done, fileOffset + done);
    if (n <= 0) return undefined;
    done += n;
  }
  return out;
};

export const encodeCompiledProgramImage = (image: CompiledProgramImage): Uint8Array => {
  const partCount = image.parts.length;
  const partCodes = new Int32Array(partCount);
  const stringParts: string[] = [];
  let hasLetInstances = false;
  for (let i = 0; i < partCount; i++) {
    const part = image.parts[i];
    if (typeof part === "string") {
      partCodes[i] = ~stringParts.length;
      stringParts.push(part);
      if (!hasLetInstances && /\bINSTANCE\b/.test(part)) hasLetInstances = true;
    } else {
      partCodes[i] = part;
    }
  }
  const envCount = image.envReads.length;
  const envNames: string[] = [];
  const envValues: string[] = [];
  const envPresent = new Uint8Array(envCount);
  for (let i = 0; i < envCount; i++) {
    envNames.push(image.envReads[i][0]);
    const val = image.envReads[i][1];
    if (val !== undefined) {
      envPresent[i] = 1;
      envValues.push(val);
    } else {
      envValues.push("");
    }
  }
  const regionsJsonBytes = encodeUtf8(JSON.stringify(image.regions));
  const rowTexts = image.rows.texts;
  const rowTextIds = new Map<string, number>();
  for (let i = 0; i < rowTexts.length; i++) rowTextIds.set(rowTexts[i], i);
  const parsedLen = image.texts.parsed.length;
  const parsedCodes = new Int32Array(parsedLen);
  const parsedExtra: string[] = [];
  for (let i = 0; i < parsedLen; i++) {
    const s = image.texts.parsed[i];
    const rowIdx = rowTextIds.get(s);
    if (rowIdx !== undefined) {
      parsedCodes[i] = rowIdx;
    } else {
      parsedCodes[i] = ~parsedExtra.length;
      parsedExtra.push(s);
    }
  }
  const stringsLen = image.texts.strings.length;
  const stringCodes = new Int32Array(stringsLen);
  const stringsExtra: string[] = [];
  for (let i = 0; i < stringsLen; i++) {
    const s = image.texts.strings[i];
    const rowIdx = rowTextIds.get(s);
    if (rowIdx !== undefined) {
      stringCodes[i] = rowIdx;
    } else {
      stringCodes[i] = ~stringsExtra.length;
      stringsExtra.push(s);
    }
  }
  const parsedIndex =
    image.texts.parsedIndex ??
    (parsedLen >= 256
      ? (buildUniqueStringIndex(image.texts.parsed) ?? new Int32Array(0))
      : new Int32Array(0));
  const stringsIndex =
    image.texts.stringsIndex ??
    (stringsLen >= 256
      ? (buildUniqueStringIndex(image.texts.strings) ?? new Int32Array(0))
      : new Int32Array(0));
  const stringModuleBytes = image.stringModuleBytes ?? new Uint8Array(0);
  const treeNameIndex =
    image.treeNameIndex ?? buildTreeNameIndex(image.parts, image.rows.names, image.rows.texts);
  const treeNameSlots = treeNameIndex?.slots ?? new Int32Array(0);
  const treeNameMeta =
    treeNameIndex !== undefined
      ? (treeNameIndex.uniqueCount & 0x0fffffff) |
        (treeNameIndex.hasNonIdentifierName ? 0x10000000 : 0) |
        (treeNameIndex.hasBang ? 0x20000000 : 0)
      : 0;
  const nodeCount = image.rows.kinds.length;
  const opCount = image.rows.operands.length;
  const linesLen = image.shipped.lines.length;
  const treesLen = image.shipped.trees.length;
  const treeCount = treesLen / 3;

  let treeNameTextIds = new Int32Array(0);
  let treeArities = new Uint8Array(0);
  let extraDefTreeBreaks = new Int32Array(0);
  let extraUnitTreeBreaks = new Int32Array(0);
  let extraDefsDisjoint = false;
  if (treeCount > 256 && stringModuleBytes.byteLength > 0) {
    treeNameTextIds = new Int32Array(treeCount);
    treeArities = new Uint8Array(treeCount);
    const rowNames = image.rows.names;
    const rowCounts = image.rows.counts;
    let tree = 0;
    for (let i = 0; i < partCount; i++) {
      const part = image.parts[i];
      if (typeof part === "string") continue;
      treeNameTextIds[tree] = rowNames[part];
      const arity = rowCounts[part] - 1;
      treeArities[tree] = arity <= 0 ? 0 : arity >= 255 ? 255 : arity;
      tree++;
    }
    const shippedTrees = image.shipped.trees;
    if (image.extraDefLines !== undefined) {
      const defLines = image.extraDefLines;
      extraDefTreeBreaks = new Int32Array(defLines.length);
      let position = 0;
      for (let i = 0; i < defLines.length; i++) {
        const itemLine = defLines[i];
        while (position < treeCount && shippedTrees[3 * position + 2] < itemLine) position++;
        extraDefTreeBreaks[i] = position;
      }
    }
    if (image.extraUnitLines !== undefined) {
      const unitLines = image.extraUnitLines;
      extraUnitTreeBreaks = new Int32Array(unitLines.length);
      let position = 0;
      for (let i = 0; i < unitLines.length; i++) {
        const itemLine = unitLines[i];
        while (position < treeCount && shippedTrees[3 * position + 2] < itemLine) position++;
        extraUnitTreeBreaks[i] = position;
      }
    }
    if (image.extraDefNames !== undefined && treeNameIndex !== undefined) {
      const extraNameSet = new Set(image.extraDefNames);
      extraDefsDisjoint = true;
      for (let t = 0; t < treeCount; t++) {
        if (extraNameSet.has(rowTexts[treeNameTextIds[t]])) {
          extraDefsDisjoint = false;
          break;
        }
      }
    }
  }

  const stringGroups: readonly (readonly string[])[] = [
    rowTexts,
    stringParts,
    image.shipped.recordFields,
    parsedExtra,
    stringsExtra,
    image.viewNames,
    image.leafNames,
    envNames,
    envValues,
    [image.config],
    treeNameIndex?.cPrefixNames ?? [],
    treeNameIndex?.moduleNodeNames ?? [],
  ];
  const encodedStrings = encodeStringGroupsIndexed(stringGroups);

  // Section 1: Warm Header (0 .. bodyOffset)
  let bodyOffset = PROG_HEADER_BYTES;
  bodyOffset += align4(envCount);
  bodyOffset += align4(regionsJsonBytes.byteLength);
  bodyOffset += parsedCodes.byteLength;
  bodyOffset += stringCodes.byteLength;
  bodyOffset += parsedIndex.byteLength;
  bodyOffset += stringsIndex.byteLength;
  bodyOffset += treeNameSlots.byteLength;
  bodyOffset += treeNameTextIds.byteLength;
  bodyOffset += align4(treeArities.byteLength);
  bodyOffset += extraDefTreeBreaks.byteLength;
  bodyOffset += extraUnitTreeBreaks.byteLength;
  bodyOffset += align4(stringModuleBytes.byteLength);
  bodyOffset += encodedStrings.groupCounts.byteLength;
  bodyOffset += encodedStrings.offsets.byteLength;
  bodyOffset += align4(encodedStrings.blob.byteLength);

  // Section 2: Cold Body (bodyOffset .. totalBytes)
  let totalBytes = bodyOffset;
  totalBytes += align4(nodeCount);
  totalBytes += align4(nodeCount * 2);
  totalBytes += nodeCount * 4 * 3;
  totalBytes += opCount * 4;
  totalBytes += partCount * 4;
  totalBytes += linesLen * 4 * 3;
  totalBytes += treesLen * 4;

  const progFlags =
    (image.rows.hasNonTlcNumber === true ? 1 : 0) |
    (encodedStrings.isUtf16 ? 2 : 0) |
    (hasLetInstances ? 4 : 0) |
    (extraDefsDisjoint ? 8 : 0);

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setInt32(0, PROG_MAGIC, true);
  view.setInt32(4, UNIT_FORMAT_VERSION, true);
  view.setInt32(8, nodeCount, true);
  view.setInt32(12, opCount, true);
  view.setInt32(16, partCount, true);
  view.setInt32(20, linesLen, true);
  view.setInt32(24, treesLen, true);
  view.setInt32(28, image.codeLength, true);
  view.setInt32(32, progFlags, true);
  view.setInt32(36, encodedStrings.offsets.length - 1, true);
  view.setInt32(40, encodedStrings.blob.byteLength, true);
  view.setInt32(44, envCount, true);
  view.setInt32(48, regionsJsonBytes.byteLength, true);
  view.setInt32(52, computeSimpleCheckFlags(image.rows), true);
  view.setInt32(56, parsedIndex.length, true);
  view.setInt32(60, stringModuleBytes.byteLength, true);
  view.setInt32(64, treeNameSlots.length, true);
  view.setInt32(68, treeNameMeta, true);
  view.setInt32(72, parsedLen, true);
  view.setInt32(76, stringsLen, true);
  view.setInt32(80, stringsIndex.length, true);
  view.setInt32(84, treeNameTextIds.length, true);
  view.setInt32(88, treeArities.byteLength, true);
  view.setInt32(92, extraDefTreeBreaks.length, true);
  view.setInt32(96, extraUnitTreeBreaks.length, true);
  view.setInt32(100, bodyOffset, true);
  view.setInt32(104, totalBytes, true);

  let pos = PROG_HEADER_BYTES;
  const writeBytes = (src: Uint8Array) => {
    out.set(src, pos);
    pos = align4(pos + src.byteLength);
  };
  const writeTyped = (src: ArrayBufferView) => {
    out.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), pos);
    pos = align4(pos + src.byteLength);
  };
  // Write Section 1 (Warm Header)
  writeBytes(envPresent);
  writeBytes(regionsJsonBytes);
  if (parsedLen > 0) writeTyped(parsedCodes);
  if (stringsLen > 0) writeTyped(stringCodes);
  if (parsedIndex.length > 0) writeTyped(parsedIndex);
  if (stringsIndex.length > 0) writeTyped(stringsIndex);
  if (treeNameSlots.length > 0) writeTyped(treeNameSlots);
  if (treeNameTextIds.length > 0) writeTyped(treeNameTextIds);
  if (treeArities.byteLength > 0) writeBytes(treeArities);
  if (extraDefTreeBreaks.length > 0) writeTyped(extraDefTreeBreaks);
  if (extraUnitTreeBreaks.length > 0) writeTyped(extraUnitTreeBreaks);
  if (stringModuleBytes.byteLength > 0) writeBytes(stringModuleBytes);
  writeTyped(encodedStrings.groupCounts);
  writeTyped(encodedStrings.offsets);
  writeBytes(encodedStrings.blob);

  // Write Section 2 (Cold Body)
  writeBytes(image.rows.kinds);
  writeTyped(image.rows.placements);
  writeTyped(image.rows.names);
  writeTyped(image.rows.firsts);
  writeTyped(image.rows.counts);
  writeTyped(image.rows.operands);
  writeTyped(partCodes);
  writeTyped(image.shipped.lines);
  writeTyped(image.shipped.columns);
  writeTyped(image.shipped.endColumns);
  writeTyped(image.shipped.trees);
  return out;
};

interface DecodedProgramHeaderMeta {
  readonly nodeCount: number;
  readonly opCount: number;
  readonly partCount: number;
  readonly linesLen: number;
  readonly treesLen: number;
  readonly codeLength: number;
  readonly hasNonTlcNumber: boolean;
  readonly isUtf16: boolean;
  readonly hasLetInstances: boolean;
  readonly extraDefsDisjoint: boolean;
  readonly totalStrings: number;
  readonly blobByteLength: number;
  readonly envCount: number;
  readonly regionsByteLength: number;
  readonly simpleCheckFlags: number;
  readonly parsedIndexLen: number;
  readonly stringModuleByteLength: number;
  readonly treeNameSlotsLen: number;
  readonly treeNameMeta: number;
  readonly parsedLen: number;
  readonly stringsLen: number;
  readonly stringsIndexLen: number;
  readonly treeNameTextIdsLen: number;
  readonly treeAritiesLen: number;
  readonly extraDefBreakLen: number;
  readonly extraUnitBreakLen: number;
  readonly bodyOffset: number;
  readonly totalFileBytes: number;
}

const parseProgramFixedHeader = (buf: Uint8Array): DecodedProgramHeaderMeta | undefined => {
  if (buf.byteLength < PROG_HEADER_BYTES) return undefined;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getInt32(0, true) !== PROG_MAGIC) return undefined;
  if (view.getInt32(4, true) !== UNIT_FORMAT_VERSION) return undefined;
  const progFlags = view.getInt32(32, true);
  const bodyOffset = view.getInt32(100, true);
  const totalFileBytes = view.getInt32(104, true);
  if (bodyOffset < PROG_HEADER_BYTES || totalFileBytes < bodyOffset) return undefined;
  return {
    nodeCount: view.getInt32(8, true),
    opCount: view.getInt32(12, true),
    partCount: view.getInt32(16, true),
    linesLen: view.getInt32(20, true),
    treesLen: view.getInt32(24, true),
    codeLength: view.getInt32(28, true),
    hasNonTlcNumber: (progFlags & 1) !== 0,
    isUtf16: (progFlags & 2) !== 0,
    hasLetInstances: (progFlags & 4) !== 0,
    extraDefsDisjoint: (progFlags & 8) !== 0,
    totalStrings: view.getInt32(36, true),
    blobByteLength: view.getInt32(40, true),
    envCount: view.getInt32(44, true),
    regionsByteLength: view.getInt32(48, true),
    simpleCheckFlags: view.getInt32(52, true),
    parsedIndexLen: view.getInt32(56, true),
    stringModuleByteLength: view.getInt32(60, true),
    treeNameSlotsLen: view.getInt32(64, true),
    treeNameMeta: view.getInt32(68, true),
    parsedLen: view.getInt32(72, true),
    stringsLen: view.getInt32(76, true),
    stringsIndexLen: view.getInt32(80, true),
    treeNameTextIdsLen: view.getInt32(84, true),
    treeAritiesLen: view.getInt32(88, true),
    extraDefBreakLen: view.getInt32(92, true),
    extraUnitBreakLen: view.getInt32(96, true),
    bodyOffset,
    totalFileBytes,
  };
};

const decodeProgramBodySlice = (
  bodyBuf: Uint8Array,
  hdr: DecodedProgramHeaderMeta,
  rowTexts: string[],
  stringParts: readonly string[],
  recordFields: string[],
): LazyProgramBody => {
  let pos = 0;
  const kinds = readUint8Slice(bodyBuf, pos, hdr.nodeCount);
  pos = align4(pos + hdr.nodeCount);
  const placements = readUint16Slice(bodyBuf, pos, hdr.nodeCount);
  pos = align4(pos + hdr.nodeCount * 2);
  const names = readInt32Slice(bodyBuf, pos, hdr.nodeCount);
  pos += hdr.nodeCount * 4;
  const firsts = readInt32Slice(bodyBuf, pos, hdr.nodeCount);
  pos += hdr.nodeCount * 4;
  const counts = readInt32Slice(bodyBuf, pos, hdr.nodeCount);
  pos += hdr.nodeCount * 4;
  const operands = readInt32Slice(bodyBuf, pos, hdr.opCount);
  pos += hdr.opCount * 4;
  const partCodes = readInt32Slice(bodyBuf, pos, hdr.partCount);
  pos += hdr.partCount * 4;
  const lines = readInt32Slice(bodyBuf, pos, hdr.linesLen);
  pos += hdr.linesLen * 4;
  const columns = readInt32Slice(bodyBuf, pos, hdr.linesLen);
  pos += hdr.linesLen * 4;
  const endColumns = readInt32Slice(bodyBuf, pos, hdr.linesLen);
  pos += hdr.linesLen * 4;
  const trees = readInt32Slice(bodyBuf, pos, hdr.treesLen);
  // eslint-disable-next-line unicorn/no-new-array
  const parts = new Array<string | number>(hdr.partCount);
  for (let i = 0; i < hdr.partCount; i++) {
    const code = partCodes[i];
    parts[i] = code < 0 ? stringParts[~code] : code;
  }
  return {
    rows: {
      kinds,
      placements,
      names,
      firsts,
      counts,
      operands,
      texts: rowTexts,
      hasNonTlcNumber: hdr.hasNonTlcNumber,
      simpleCheckFlags: hdr.simpleCheckFlags,
    },
    parts,
    shipped: {
      lines,
      columns,
      endColumns,
      trees,
      recordFields,
    },
  };
};

const decodeCompiledProgramHeader = (
  headerBuf: Uint8Array,
  hdr: DecodedProgramHeaderMeta,
  readBodyBuf: () => Uint8Array,
  useLazyBody: boolean,
): CompiledProgramImage | undefined => {
  if (headerBuf.byteLength < hdr.bodyOffset) return undefined;
  let pos = PROG_HEADER_BYTES;
  const envPresent = readUint8Slice(headerBuf, pos, hdr.envCount);
  pos = align4(pos + hdr.envCount);
  const regions = JSON.parse(decodeUtf8(headerBuf, pos, hdr.regionsByteLength)) as ProgramRegion[];
  pos = align4(pos + hdr.regionsByteLength);
  const parsedCodes = hdr.parsedLen > 0 ? readInt32Slice(headerBuf, pos, hdr.parsedLen) : undefined;
  pos += hdr.parsedLen * 4;
  const stringCodes =
    hdr.stringsLen > 0 ? readInt32Slice(headerBuf, pos, hdr.stringsLen) : undefined;
  pos += hdr.stringsLen * 4;
  const parsedIndex =
    hdr.parsedIndexLen > 0 ? readInt32Slice(headerBuf, pos, hdr.parsedIndexLen) : undefined;
  pos += hdr.parsedIndexLen * 4;
  const stringsIndex =
    hdr.stringsIndexLen > 0 ? readInt32Slice(headerBuf, pos, hdr.stringsIndexLen) : undefined;
  pos += hdr.stringsIndexLen * 4;
  const treeNameSlots =
    hdr.treeNameSlotsLen > 0 ? readInt32Slice(headerBuf, pos, hdr.treeNameSlotsLen) : undefined;
  pos += hdr.treeNameSlotsLen * 4;
  const treeNameTextIds =
    hdr.treeNameTextIdsLen > 0 ? readInt32Slice(headerBuf, pos, hdr.treeNameTextIdsLen) : undefined;
  pos += hdr.treeNameTextIdsLen * 4;
  const treeArities =
    hdr.treeAritiesLen > 0 ? readUint8Slice(headerBuf, pos, hdr.treeAritiesLen) : undefined;
  pos = align4(pos + hdr.treeAritiesLen);
  const extraDefTreeBreaks =
    hdr.extraDefBreakLen > 0 ? readInt32Slice(headerBuf, pos, hdr.extraDefBreakLen) : undefined;
  pos += hdr.extraDefBreakLen * 4;
  const extraUnitTreeBreaks =
    hdr.extraUnitBreakLen > 0 ? readInt32Slice(headerBuf, pos, hdr.extraUnitBreakLen) : undefined;
  pos += hdr.extraUnitBreakLen * 4;
  const stringModuleBytes =
    hdr.stringModuleByteLength > 0
      ? readUint8Slice(headerBuf, pos, hdr.stringModuleByteLength)
      : undefined;
  pos = align4(pos + hdr.stringModuleByteLength);

  pos = align4(pos);
  const groupCounts = readInt32Slice(headerBuf, pos, 12);
  pos += 12 * 4;
  const strOffsets = readInt32Slice(headerBuf, pos, hdr.totalStrings + 1);
  pos += (hdr.totalStrings + 1) * 4;
  const strBig = hdr.isUtf16
    ? decodeUtf16Le(headerBuf, pos, hdr.blobByteLength)
    : decodeUtf8(headerBuf, pos, hdr.blobByteLength);

  const groupBases = new Int32Array(12);
  for (let g = 1; g < 12; g++) groupBases[g] = groupBases[g - 1] + groupCounts[g - 1];
  const sliceGroup = (g: number): string[] => {
    const base = groupBases[g];
    const count = groupCounts[g];
    // eslint-disable-next-line unicorn/no-new-array
    const arr = new Array<string>(count);
    for (let i = 0; i < count; i++) {
      arr[i] = strBig.slice(strOffsets[base + i], strOffsets[base + i + 1]);
    }
    return arr;
  };
  const stringParts = sliceGroup(1);
  const recordFields = sliceGroup(2);
  const stringsExtra = sliceGroup(4);
  const viewNames = sliceGroup(5);
  const leafNames = sliceGroup(6);
  const envNames = sliceGroup(7);
  const envValues = sliceGroup(8);
  const configGroup = sliceGroup(9);
  const cPrefixNames = sliceGroup(10);
  const moduleNodeNames = sliceGroup(11);

  const treeNameIndex: TreeNameIndex | undefined =
    treeNameSlots !== undefined
      ? {
          slots: treeNameSlots,
          uniqueCount: hdr.treeNameMeta & 0x0fffffff,
          hasNonIdentifierName: (hdr.treeNameMeta & 0x10000000) !== 0,
          hasBang: (hdr.treeNameMeta & 0x20000000) !== 0,
          cPrefixNames,
          moduleNodeNames,
          extraDefsDisjoint: hdr.extraDefsDisjoint,
        }
      : undefined;

  const rowTextCount = groupCounts[0];
  let rowTexts: string[];
  let parsedTexts: string[];
  let stringTexts: string[];
  let parsedLazy: LazyStringList | undefined;
  let stringsLazy: LazyStringList | undefined;
  if (rowTextCount <= 4096) {
    rowTexts = sliceGroup(0);
    const parsedExtra = sliceGroup(3);
    // eslint-disable-next-line unicorn/no-new-array
    parsedTexts = new Array<string>(hdr.parsedLen);
    if (parsedCodes !== undefined) {
      for (let i = 0; i < hdr.parsedLen; i++) {
        const code = parsedCodes[i];
        parsedTexts[i] = code >= 0 ? rowTexts[code] : parsedExtra[~code];
      }
    }
    // eslint-disable-next-line unicorn/no-new-array
    stringTexts = new Array<string>(hdr.stringsLen);
    if (stringCodes !== undefined) {
      for (let i = 0; i < hdr.stringsLen; i++) {
        const code = stringCodes[i];
        stringTexts[i] = code >= 0 ? rowTexts[code] : stringsExtra[~code];
      }
    }
  } else {
    const rowTextBase = groupBases[0];
    const parsedExtraBase = groupBases[3];
    const parsedExtraCount = groupCounts[3];
    // eslint-disable-next-line unicorn/no-new-array
    const rowTextCache = new Array<string | undefined>(rowTextCount);
    const getRowText = (i: number): string => {
      let s = rowTextCache[i];
      if (s === undefined) {
        const idx = rowTextBase + i;
        s = strBig.slice(strOffsets[idx], strOffsets[idx + 1]);
        rowTextCache[i] = s;
      }
      return s;
    };
    // eslint-disable-next-line unicorn/no-new-array
    const parsedExtraCache = new Array<string | undefined>(parsedExtraCount);
    const getParsedExtra = (i: number): string => {
      let s = parsedExtraCache[i];
      if (s === undefined) {
        const idx = parsedExtraBase + i;
        s = strBig.slice(strOffsets[idx], strOffsets[idx + 1]);
        parsedExtraCache[i] = s;
      }
      return s;
    };
    rowTexts = createLazyArrayProxy(rowTextCount, getRowText);
    if (parsedCodes !== undefined) {
      const lazyParsed: LazyStringList = {
        length: hdr.parsedLen,
        get(i: number): string {
          const code = parsedCodes[i];
          return code >= 0 ? getRowText(code) : getParsedExtra(~code);
        },
      };
      parsedLazy = lazyParsed;
      parsedTexts = createLazyArrayProxy(hdr.parsedLen, (i) => lazyParsed.get(i));
    } else {
      parsedTexts = [];
    }
    if (stringCodes !== undefined) {
      const lazyStrings: LazyStringList = {
        length: hdr.stringsLen,
        get(i: number): string {
          const code = stringCodes[i];
          return code >= 0 ? getRowText(code) : stringsExtra[~code];
        },
      };
      stringsLazy = lazyStrings;
      stringTexts = createLazyArrayProxy(hdr.stringsLen, (i) => lazyStrings.get(i));
    } else {
      stringTexts = [];
    }
  }

  const envReads: [string, string | undefined][] = [];
  for (let i = 0; i < hdr.envCount; i++) {
    envReads.push([envNames[i], envPresent[i] === 1 ? envValues[i] : undefined]);
  }
  const texts = {
    parsed: parsedTexts,
    strings: stringTexts,
    parsedIndex,
    stringsIndex,
    parsedLazy,
    stringsLazy,
  };
  const config = configGroup[0] ?? "";

  if (
    useLazyBody &&
    treeNameTextIds !== undefined &&
    treeArities !== undefined &&
    extraDefTreeBreaks !== undefined &&
    extraUnitTreeBreaks !== undefined
  ) {
    let loadedBody: LazyProgramBody | undefined;
    let hostProcessPatch: readonly [string, string] | undefined;
    const loadBody = (): LazyProgramBody => {
      if (loadedBody === undefined) {
        const patchedStringParts =
          hostProcessPatch === undefined
            ? stringParts
            : stringParts.map((part) =>
                part === hostProcessPatch![0] ? hostProcessPatch![1] : part,
              );
        loadedBody = decodeProgramBodySlice(
          readBodyBuf(),
          hdr,
          rowTexts,
          patchedStringParts,
          recordFields,
        );
      }
      return loadedBody;
    };
    const lazyHeader: LazyProgramHeader = {
      treeCount: hdr.treesLen / 3,
      hasNonTlcNumber: hdr.hasNonTlcNumber,
      hasLetInstances: hdr.hasLetInstances,
      simpleCheckFlags: hdr.simpleCheckFlags,
      stringParts,
      recordFields,
      rowTexts,
      treeNameTextIds,
      treeArities,
      extraDefTreeBreaks,
      extraUnitTreeBreaks,
      loadBody,
      applyHostProcessPatch: (oldPart: string, newPart: string) => {
        hostProcessPatch = [oldPart, newPart];
        if (loadedBody !== undefined) {
          loadedBody = undefined;
        }
      },
    };
    return {
      get rows() {
        return loadBody().rows;
      },
      get parts() {
        return loadBody().parts;
      },
      get shipped() {
        return loadBody().shipped;
      },
      texts,
      codeLength: hdr.codeLength,
      config,
      viewNames,
      leafNames,
      regions,
      envReads,
      stringModuleBytes,
      treeNameIndex,
      lazyHeader,
    };
  }

  const body = decodeProgramBodySlice(readBodyBuf(), hdr, rowTexts, stringParts, recordFields);
  return {
    rows: body.rows,
    parts: body.parts,
    shipped: body.shipped,
    texts,
    codeLength: hdr.codeLength,
    config,
    viewNames,
    leafNames,
    regions,
    envReads,
    stringModuleBytes,
    treeNameIndex,
  };
};

export const decodeCompiledProgramImage = (buf: Uint8Array): CompiledProgramImage | undefined => {
  const hdr = parseProgramFixedHeader(buf);
  if (hdr === undefined || buf.byteLength < hdr.totalFileBytes) return undefined;
  return decodeCompiledProgramHeader(
    buf,
    hdr,
    () => buf.subarray(hdr.bodyOffset, hdr.totalFileBytes),
    false,
  );
};

const MAX_MEMORY_PROGRAMS = 8;
const memoryPrograms = new Map<string, WeakRef<CompiledProgramImage>>();
let lastMemoryProgramKey: string | undefined;
let lastMemoryProgram: CompiledProgramImage | undefined;

export const loadCompiledProgramImage = (key: string): CompiledProgramImage | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  if (lastMemoryProgramKey === key && lastMemoryProgram !== undefined) return lastMemoryProgram;
  const inMemory = memoryPrograms.get(key)?.deref();
  if (inMemory !== undefined) {
    lastMemoryProgramKey = key;
    lastMemoryProgram = inMemory;
    return inMemory;
  }
  if (memoryPrograms.has(key)) memoryPrograms.delete(key);
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tlp`);
  try {
    const fd = builtins.fs.openSync(filePath, "r");
    let image: CompiledProgramImage | undefined;
    try {
      const fixedBuf = readSliceFromFd(builtins.fs, fd, 0, PROG_HEADER_BYTES);
      const hdr = fixedBuf === undefined ? undefined : parseProgramFixedHeader(fixedBuf);
      if (hdr === undefined) return undefined;
      const canUseLazy =
        hdr.treeNameTextIdsLen > 256 && hdr.stringModuleByteLength > 0 && hdr.treeAritiesLen > 0;
      if (canUseLazy) {
        const headerBuf = new Uint8Array(hdr.bodyOffset);
        headerBuf.set(fixedBuf!, 0);
        let done = PROG_HEADER_BYTES;
        while (done < hdr.bodyOffset) {
          const n = builtins.fs.readSync(fd, headerBuf, done, hdr.bodyOffset - done, done);
          if (n <= 0) return undefined;
          done += n;
        }
        const bodyOffset = hdr.bodyOffset;
        const bodyLen = hdr.totalFileBytes - bodyOffset;
        image = decodeCompiledProgramHeader(
          headerBuf,
          hdr,
          () => {
            const bodyFd = builtins.fs.openSync(filePath, "r");
            try {
              const bodyBuf = readSliceFromFd(builtins.fs, bodyFd, bodyOffset, bodyLen);
              if (bodyBuf === undefined) throw new TlaError("truncated .tlp body");
              return bodyBuf;
            } finally {
              builtins.fs.closeSync(bodyFd);
            }
          },
          true,
        );
      } else {
        const raw = new Uint8Array(hdr.totalFileBytes);
        raw.set(fixedBuf!, 0);
        let done = PROG_HEADER_BYTES;
        while (done < hdr.totalFileBytes) {
          const n = builtins.fs.readSync(fd, raw, done, hdr.totalFileBytes - done, done);
          if (n <= 0) return undefined;
          done += n;
        }
        image = decodeCompiledProgramHeader(
          raw,
          hdr,
          () => raw.subarray(hdr.bodyOffset, hdr.totalFileBytes),
          false,
        );
      }
    } finally {
      builtins.fs.closeSync(fd);
    }
    if (image === undefined) return undefined;
    if (memoryPrograms.size >= MAX_MEMORY_PROGRAMS) {
      const oldest = memoryPrograms.keys().next().value;
      if (oldest !== undefined) memoryPrograms.delete(oldest);
    }
    memoryPrograms.set(key, new WeakRef(image));
    lastMemoryProgramKey = key;
    lastMemoryProgram = image;
    return image;
  } catch {
    return undefined;
  }
};

export const saveCompiledProgramImage = (key: string, image: CompiledProgramImage): void => {
  if (!areModuleUnitsEnabled()) return;
  if (memoryPrograms.size >= MAX_MEMORY_PROGRAMS) {
    const oldest = memoryPrograms.keys().next().value;
    if (oldest !== undefined) memoryPrograms.delete(oldest);
  }
  memoryPrograms.set(key, new WeakRef(image));
  lastMemoryProgramKey = key;
  lastMemoryProgram = image;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tlp`);
  try {
    if (builtins.fs.existsSync(filePath)) return;
    writeAtomic(builtins, filePath, encodeCompiledProgramImage(image));
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

export const encodeCachedFactsImage = (image: CachedFactsImage): Uint8Array => {
  const hasShown = image.shownExcept !== null;
  const shownLen = hasShown ? image.shownExcept.length : 0;
  let totalBytes = 40;
  totalBytes += image.local.byteLength;
  totalBytes += image.rows.byteLength;
  totalBytes += image.effects.byteLength;
  totalBytes += image.letStarts.byteLength;
  totalBytes += image.letEffects.byteLength;
  totalBytes += align4(shownLen);

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setInt32(0, FACTS_MAGIC, true);
  view.setInt32(4, UNIT_FORMAT_VERSION, true);
  view.setInt32(8, image.definitionCount, true);
  view.setInt32(12, image.words, true);
  view.setInt32(16, image.letEffects.length, true);
  view.setInt32(20, hasShown ? shownLen : -1, true);
  view.setInt32(24, image.hasTlcEval ? 1 : 0, true);
  view.setInt32(28, image.hasEffectful ? 1 : 0, true);
  view.setInt32(32, 0, true);
  view.setInt32(36, 0, true);

  let pos = 40;
  const writeTyped = (src: ArrayBufferView) => {
    out.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength), pos);
    pos = align4(pos + src.byteLength);
  };
  writeTyped(image.local);
  writeTyped(image.rows);
  writeTyped(image.effects);
  writeTyped(image.letStarts);
  writeTyped(image.letEffects);
  if (image.shownExcept !== null) {
    out.set(image.shownExcept, pos);
  }
  return out;
};

const readUint32Slice = (buf: Uint8Array, offset: number, length: number): Uint32Array => {
  const byteOffset = buf.byteOffset + offset;
  if ((byteOffset & 3) === 0) return new Uint32Array(buf.buffer, byteOffset, length);
  const copy = new Uint8Array(length * 4);
  copy.set(buf.subarray(offset, offset + length * 4));
  return new Uint32Array(copy.buffer);
};

export const decodeCachedFactsImage = (buf: Uint8Array): CachedFactsImage | undefined => {
  if (buf.byteLength < 40) return undefined;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getInt32(0, true) !== FACTS_MAGIC) return undefined;
  if (view.getInt32(4, true) !== UNIT_FORMAT_VERSION) return undefined;
  const definitionCount = view.getInt32(8, true);
  const words = view.getInt32(12, true);
  const letCount = view.getInt32(16, true);
  const shownLen = view.getInt32(20, true);
  const hasTlcEval = view.getInt32(24, true) !== 0;
  const hasEffectful = view.getInt32(28, true) !== 0;
  const rowCount = definitionCount * words;
  const expectedMin =
    40 + rowCount * 4 * 2 + definitionCount * 4 * 2 + letCount * 4 + (shownLen > 0 ? shownLen : 0);
  if (buf.byteLength < expectedMin) return undefined;

  let pos = 40;
  const local = readUint32Slice(buf, pos, rowCount);
  pos += rowCount * 4;
  const rows = readUint32Slice(buf, pos, rowCount);
  pos += rowCount * 4;
  const effects = readUint32Slice(buf, pos, definitionCount);
  pos += definitionCount * 4;
  const letStarts = readInt32Slice(buf, pos, definitionCount);
  pos += definitionCount * 4;
  const letEffects = readUint32Slice(buf, pos, letCount);
  pos += letCount * 4;
  const shownExcept = shownLen >= 0 ? readUint8Slice(buf, pos, shownLen) : null;
  return {
    definitionCount,
    words,
    local,
    rows,
    effects,
    letStarts,
    letEffects,
    shownExcept,
    hasTlcEval,
    hasEffectful,
  };
};

const MAX_MEMORY_FACTS = 8;
const memoryFacts = new Map<string, WeakRef<CachedFactsImage>>();

export const loadCachedFactsImage = (key: string): CachedFactsImage | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const inMemory = memoryFacts.get(key)?.deref();
  if (inMemory !== undefined) return inMemory;
  if (memoryFacts.has(key)) memoryFacts.delete(key);
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tlf`);
  try {
    const raw = builtins.fs.readFileSync(filePath);
    const image = decodeCachedFactsImage(raw);
    if (image === undefined) return undefined;
    if (memoryFacts.size >= MAX_MEMORY_FACTS) {
      const oldest = memoryFacts.keys().next().value;
      if (oldest !== undefined) memoryFacts.delete(oldest);
    }
    memoryFacts.set(key, new WeakRef(image));
    return image;
  } catch {
    return undefined;
  }
};

export const saveCachedFactsImage = (key: string, image: CachedFactsImage): void => {
  if (!areModuleUnitsEnabled()) return;
  if (memoryFacts.size >= MAX_MEMORY_FACTS) {
    const oldest = memoryFacts.keys().next().value;
    if (oldest !== undefined) memoryFacts.delete(oldest);
  }
  memoryFacts.set(key, new WeakRef(image));
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tlf`);
  try {
    if (builtins.fs.existsSync(filePath)) return;
    writeAtomic(builtins, filePath, encodeCachedFactsImage(image));
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

const MAX_MEMORY_DOM = 4;
const memoryDom = new Map<string, string>();

export const loadCachedDomTablesJson = (key: string): string | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const inMemory = memoryDom.get(key);
  if (inMemory !== undefined) return inMemory;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tld`);
  try {
    const json = builtins.fs.readFileSync(filePath, "utf8");
    if (memoryDom.size >= MAX_MEMORY_DOM) {
      const oldest = memoryDom.keys().next().value;
      if (oldest !== undefined) memoryDom.delete(oldest);
    }
    memoryDom.set(key, json);
    return json;
  } catch {
    return undefined;
  }
};

export const saveCachedDomTablesJson = (key: string, json: string): void => {
  if (!areModuleUnitsEnabled()) return;
  if (memoryDom.size >= MAX_MEMORY_DOM) {
    const oldest = memoryDom.keys().next().value;
    if (oldest !== undefined) memoryDom.delete(oldest);
  }
  memoryDom.set(key, json);
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tld`);
  try {
    if (builtins.fs.existsSync(filePath)) return;
    writeAtomic(builtins, filePath, encodeUtf8(json));
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

export interface EntryReadFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

export interface CompiledEntryImage {
  readonly version: number;
  readonly programImageKey: string;
  readonly specName: string;
  readonly config: string;
  readonly isLowered: boolean;
  readonly hasProcessWord: boolean;
  readonly hostProcessKey: string;
  readonly navigatorKey: string;
  readonly notes: readonly string[];
  readonly warnings: readonly { readonly message: string; readonly code: string | undefined }[];
  readonly exportCounts:
    | { readonly called: number; readonly functions: number; readonly calledOnLiterals: number }
    | undefined;
  readonly frame: string | undefined;
  readonly exportTables: readonly (readonly [string, number])[] | undefined;
  readonly shownNames: readonly (readonly [string, string])[] | undefined;
  readonly readFiles: readonly EntryReadFile[];
  readonly existingFiles: readonly string[];
  readonly missingFiles: readonly string[];
  readonly dirExists: readonly (readonly [string, boolean])[];
  readonly dirListings: readonly (readonly [string, readonly string[]])[];
  readonly realpaths: readonly (readonly [string, string])[];
  readonly envVars: readonly (readonly [string, string | null])[];
}

export const loadCompiledEntryImage = (key: string): CompiledEntryImage | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tle`);
  try {
    const parsed: unknown = JSON.parse(builtins.fs.readFileSync(filePath, "utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as CompiledEntryImage).version !== UNIT_FORMAT_VERSION
    ) {
      return undefined;
    }
    return parsed as CompiledEntryImage;
  } catch {
    return undefined;
  }
};

export const saveCompiledEntryImage = (key: string, image: CompiledEntryImage): void => {
  if (!areModuleUnitsEnabled()) return;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tle`);
  try {
    writeAtomic(builtins, filePath, encodeUtf8(JSON.stringify(image)));
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

export type EncodedFragmentRef =
  | string
  | number
  | boolean
  | null
  | readonly [0, string]
  | readonly [1]
  | readonly [2]
  | readonly [3]
  | readonly [4, string]
  | readonly [5, string]
  | readonly [6, number, 0 | 1]
  | readonly [7, EncodedFragmentRef, EncodedFragmentRef, 0 | 1, EncodedFragmentRef]
  | readonly [8, string, number]
  | readonly [9, string]
  | readonly [10, readonly EncodedFragmentRef[]]
  | readonly [11, string]
  | readonly [12, EncodedFragmentRef]
  | readonly [13, string]
  | readonly [14, readonly EncodedFragmentRef[]]
  | readonly [15, readonly string[], readonly EncodedFragmentRef[]]
  | readonly [16, readonly EncodedFragmentRef[], readonly EncodedFragmentRef[]]
  | readonly [17]
  | readonly [18, readonly EncodedFragmentRef[]]
  | readonly [19, number]
  | readonly [20, number, EncodedFragmentRef];

export type CachedFragmentRefSlot = string | number | boolean | null | readonly [number];

export type CachedFragmentRecord = readonly [
  key: string,
  repCode: number,
  slotCount: number,
  arity: number,
  flags: number,
  templateIndex: number,
  refs: readonly CachedFragmentRefSlot[],
];

export interface CompiledFragmentsImage {
  readonly nodeVersion: string;
  readonly refPool: readonly EncodedFragmentRef[];
  readonly fragments: readonly CachedFragmentRecord[];
  readonly bundleJs: string;
  readonly v8CachedData: Uint8Array;
  readonly extraMetaJson?: string;
}

export interface BinaryFragmentsImage {
  readonly nodeVersion: string;
  readonly strBig: string;
  readonly strOffsets: Int32Array;
  readonly strCache: (string | undefined)[];
  readonly fragKeySlots: Int32Array;
  readonly poolOffsets: Int32Array;
  readonly poolWords: Int32Array;
  readonly poolNums: Float64Array;
  readonly fragMeta: Int32Array;
  readonly fragRefOffsets: Int32Array;
  readonly fragRefSlots: Int32Array;
  readonly bundleJs: string;
  readonly v8CachedData: Uint8Array;
  readonly rawMetaBytes: Uint8Array;
  readonly extraMetaJson: string;
  readonly rawExtraMetaBytes: Uint8Array;
}

const align8 = (n: number): number => (n + 7) & ~7;

const encodeBinaryFragmentsMeta = (
  refPool: readonly EncodedFragmentRef[],
  fragments: readonly CachedFragmentRecord[],
): Uint8Array => {
  const strings: string[] = [];
  const strIds = new Map<string, number>();
  const internStr = (s: string): number => {
    let id = strIds.get(s);
    if (id === undefined) {
      id = strings.length;
      strings.push(s);
      strIds.set(s, id);
    }
    return id;
  };
  const poolNums: number[] = [];
  const poolWords: number[] = [];
  const poolOffsets: number[] = [];
  const writeRef = (spec: EncodedFragmentRef): void => {
    if (spec === null) {
      poolWords.push(-1);
      return;
    }
    if (typeof spec === "boolean") {
      poolWords.push(spec ? -3 : -2);
      return;
    }
    if (typeof spec === "string") {
      poolWords.push(-4, internStr(spec));
      return;
    }
    if (typeof spec === "number") {
      if ((spec | 0) === spec && !Object.is(spec, -0)) {
        poolWords.push(-5, spec);
      } else {
        const idx = poolNums.length;
        poolNums.push(spec);
        poolWords.push(-6, idx);
      }
      return;
    }
    const tag = spec[0];
    poolWords.push(tag);
    switch (tag) {
      case 0:
      case 4:
      case 5:
      case 9:
      case 11:
      case 13:
        poolWords.push(internStr(spec[1]));
        break;
      case 1:
      case 2:
      case 3:
      case 17:
        break;
      case 6:
        poolWords.push(spec[1], spec[2]);
        break;
      case 7:
        poolWords.push(spec[3]);
        writeRef(spec[1]);
        writeRef(spec[2]);
        writeRef(spec[4]);
        break;
      case 8:
        poolWords.push(internStr(spec[1]), spec[2]);
        break;
      case 10:
      case 14:
      case 18: {
        const items = spec[1];
        poolWords.push(items.length);
        for (let i = 0; i < items.length; i++) writeRef(items[i]);
        break;
      }
      case 12:
        writeRef(spec[1]);
        break;
      case 15: {
        const keys = spec[1];
        const vals = spec[2];
        poolWords.push(keys.length);
        for (let i = 0; i < keys.length; i++) poolWords.push(internStr(keys[i]));
        for (let i = 0; i < vals.length; i++) writeRef(vals[i]);
        break;
      }
      case 16: {
        const dom = spec[1];
        const rng = spec[2];
        poolWords.push(dom.length);
        for (let i = 0; i < dom.length; i++) writeRef(dom[i]);
        for (let i = 0; i < rng.length; i++) writeRef(rng[i]);
        break;
      }
      case 19:
        poolWords.push(spec[1]);
        break;
      case 20:
        poolWords.push(spec[1]);
        writeRef(spec[2]);
        break;
    }
  };
  for (let i = 0; i < refPool.length; i++) {
    poolOffsets.push(poolWords.length);
    writeRef(refPool[i]);
  }
  const fragCount = fragments.length;
  const fragMeta = new Int32Array(fragCount * 6);
  const fragRefOffsets = new Int32Array(fragCount + 1);
  let totalSlots = 0;
  for (let i = 0; i < fragCount; i++) {
    fragRefOffsets[i] = totalSlots;
    totalSlots += fragments[i][6].length;
  }
  fragRefOffsets[fragCount] = totalSlots;
  const fragRefSlots = new Int32Array(totalSlots);
  let slotCursor = 0;
  for (let i = 0; i < fragCount; i++) {
    const rec = fragments[i];
    const base = i * 6;
    fragMeta[base] = internStr(rec[0]);
    fragMeta[base + 1] = rec[1];
    fragMeta[base + 2] = rec[2];
    fragMeta[base + 3] = rec[3];
    fragMeta[base + 4] = rec[4];
    fragMeta[base + 5] = rec[5];
    const refs = rec[6];
    for (let j = 0; j < refs.length; j++) {
      const slot = refs[j];
      if (slot === null) {
        fragRefSlots[slotCursor++] = -1;
      } else if (typeof slot === "boolean") {
        fragRefSlots[slotCursor++] = slot ? -3 : -2;
      } else if (typeof slot === "string") {
        fragRefSlots[slotCursor++] = -1028 - internStr(slot);
      } else if (typeof slot === "number") {
        if ((slot | 0) === slot && slot >= 0 && slot <= 1023 && !Object.is(slot, -0)) {
          fragRefSlots[slotCursor++] = -4 - slot;
        } else {
          const poolId = poolOffsets.length;
          poolOffsets.push(poolWords.length);
          writeRef(slot);
          fragRefSlots[slotCursor++] = poolId;
        }
      } else {
        fragRefSlots[slotCursor++] = slot[0];
      }
    }
  }
  const encodedStrings = encodeIndexedStringBlob(strings);
  let keyCap = 16;
  const keyNeeded = fragCount * 2;
  while (keyCap < keyNeeded) keyCap <<= 1;
  const keyMask = keyCap - 1;
  const fragKeySlots = new Int32Array(fragCount === 0 ? 0 : keyCap);
  for (let i = 0; i < fragCount; i++) {
    const key = fragments[i][0];
    let slot = hashUniqueString(key) & keyMask;
    for (;;) {
      const existing = fragKeySlots[slot];
      if (existing === 0) {
        fragKeySlots[slot] = i + 1;
        break;
      }
      if (fragments[existing - 1][0] === key) break;
      slot = (slot + 1) & keyMask;
    }
  }
  const poolCount = poolOffsets.length;
  const poolWordCount = poolWords.length;
  const poolNumCount = poolNums.length;
  // Layout inside metaBuf:
  // [header 36B] [strOffsets (strCount+1)*4] [strBlob (align4)]
  // [fragKeySlots] [poolOffsets] [poolWords] [align8 -> poolNums]
  // [fragMeta] [fragRefOffsets] [fragRefSlots]
  let size = 36;
  size += encodedStrings.offsets.byteLength;
  size = align4(size + encodedStrings.blob.byteLength);
  size += fragKeySlots.byteLength + poolCount * 4 + poolWordCount * 4;
  size = align8(size) + poolNumCount * 8;
  size += fragMeta.byteLength + fragRefOffsets.byteLength + fragRefSlots.byteLength;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setInt32(0, strings.length, true);
  view.setInt32(4, encodedStrings.blob.byteLength, true);
  view.setInt32(8, encodedStrings.isUtf16 ? 1 : 0, true);
  view.setInt32(12, poolCount, true);
  view.setInt32(16, poolWordCount, true);
  view.setInt32(20, poolNumCount, true);
  view.setInt32(24, fragCount, true);
  view.setInt32(28, totalSlots, true);
  view.setInt32(32, fragKeySlots.length, true);
  let pos = 36;
  out.set(new Uint8Array(encodedStrings.offsets.buffer), pos);
  pos += encodedStrings.offsets.byteLength;
  out.set(encodedStrings.blob, pos);
  pos = align4(pos + encodedStrings.blob.byteLength);
  if (fragKeySlots.byteLength > 0) {
    out.set(new Uint8Array(fragKeySlots.buffer), pos);
    pos += fragKeySlots.byteLength;
  }
  new Int32Array(out.buffer, pos, poolCount).set(poolOffsets);
  pos += poolCount * 4;
  new Int32Array(out.buffer, pos, poolWordCount).set(poolWords);
  pos = align8(pos + poolWordCount * 4);
  new Float64Array(out.buffer, pos, poolNumCount).set(poolNums);
  pos += poolNumCount * 8;
  out.set(new Uint8Array(fragMeta.buffer), pos);
  pos += fragMeta.byteLength;
  out.set(new Uint8Array(fragRefOffsets.buffer), pos);
  pos += fragRefOffsets.byteLength;
  out.set(new Uint8Array(fragRefSlots.buffer), pos);
  return out;
};

const writeBinaryFragmentsFile = (
  builtins: NodeBuiltins,
  filePath: string,
  nodeVersion: string,
  metaBytes: Uint8Array,
  extraMetaBytes: Uint8Array,
  bundleBytes: Uint8Array,
  cachedBytes: Uint8Array,
): void => {
  const verBytes = encodeUtf8(nodeVersion);
  const metaStart = align4(28 + verBytes.byteLength);
  const extraStart = metaStart + metaBytes.byteLength;
  const bundleStart = extraStart + extraMetaBytes.byteLength;
  const cachedStart = bundleStart + bundleBytes.byteLength;
  const out = new Uint8Array(cachedStart + cachedBytes.byteLength);
  const view = new DataView(out.buffer);
  view.setInt32(0, FRAG_MAGIC, true);
  view.setInt32(4, UNIT_FORMAT_VERSION, true);
  view.setInt32(8, verBytes.byteLength, true);
  view.setInt32(12, metaBytes.byteLength, true);
  view.setInt32(16, bundleBytes.byteLength, true);
  view.setInt32(20, cachedBytes.byteLength, true);
  view.setInt32(24, extraMetaBytes.byteLength, true);
  out.set(verBytes, 28);
  out.set(metaBytes, metaStart);
  if (extraMetaBytes.byteLength > 0) out.set(extraMetaBytes, extraStart);
  out.set(bundleBytes, bundleStart);
  out.set(cachedBytes, cachedStart);
  writeAtomic(builtins, filePath, out);
};

export const loadCompiledFragmentsImage = (key: string): BinaryFragmentsImage | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tlj`);
  try {
    const raw = builtins.fs.readFileSync(filePath);
    if (raw.byteLength < 28) return undefined;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (view.getInt32(0, true) !== FRAG_MAGIC) return undefined;
    if (view.getInt32(4, true) !== UNIT_FORMAT_VERSION) return undefined;
    const verLen = view.getInt32(8, true);
    const metaLen = view.getInt32(12, true);
    const bundleLen = view.getInt32(16, true);
    const cachedLen = view.getInt32(20, true);
    const extraLen = view.getInt32(24, true);
    const metaStart = align4(28 + verLen);
    const extraStart = metaStart + metaLen;
    const bundleStart = extraStart + extraLen;
    const cachedStart = bundleStart + bundleLen;
    if (
      verLen < 0 ||
      metaLen < 36 ||
      extraLen < 0 ||
      bundleLen < 0 ||
      cachedLen < 0 ||
      cachedStart + cachedLen > raw.byteLength
    ) {
      return undefined;
    }
    const nodeVersion = decodeUtf8(raw, 28, verLen);
    const rawMetaBytes = raw.subarray(metaStart, metaStart + metaLen);
    const rawExtraMetaBytes = raw.subarray(extraStart, extraStart + extraLen);
    const extraMetaJson = extraLen > 0 ? decodeUtf8(raw, extraStart, extraLen) : "";
    const metaView = new DataView(
      rawMetaBytes.buffer,
      rawMetaBytes.byteOffset,
      rawMetaBytes.byteLength,
    );
    const strCount = metaView.getInt32(0, true);
    const strBlobLen = metaView.getInt32(4, true);
    const strIsUtf16 = metaView.getInt32(8, true) !== 0;
    const poolCount = metaView.getInt32(12, true);
    const poolWordCount = metaView.getInt32(16, true);
    const poolNumCount = metaView.getInt32(20, true);
    const fragCount = metaView.getInt32(24, true);
    const fragRefSlotCount = metaView.getInt32(28, true);
    const fragKeySlotCount = metaView.getInt32(32, true);
    let pos = 36;
    const strOffsets = readInt32Slice(rawMetaBytes, pos, strCount + 1);
    pos += (strCount + 1) * 4;
    const strBig = strIsUtf16
      ? decodeUtf16Le(rawMetaBytes, pos, strBlobLen)
      : decodeUtf8(rawMetaBytes, pos, strBlobLen);
    pos = align4(pos + strBlobLen);
    const fragKeySlots = readInt32Slice(rawMetaBytes, pos, fragKeySlotCount);
    pos += fragKeySlotCount * 4;
    const poolOffsets = readInt32Slice(rawMetaBytes, pos, poolCount);
    pos += poolCount * 4;
    const poolWords = readInt32Slice(rawMetaBytes, pos, poolWordCount);
    pos = align8(pos + poolWordCount * 4);
    const poolNums = readFloat64Slice(rawMetaBytes, pos, poolNumCount);
    pos += poolNumCount * 8;
    const fragMeta = readInt32Slice(rawMetaBytes, pos, fragCount * 6);
    pos += fragCount * 6 * 4;
    const fragRefOffsets = readInt32Slice(rawMetaBytes, pos, fragCount + 1);
    pos += (fragCount + 1) * 4;
    const fragRefSlots = readInt32Slice(rawMetaBytes, pos, fragRefSlotCount);
    const bundleJs = decodeUtf8(raw, bundleStart, bundleLen);
    const v8CachedData = raw.subarray(cachedStart, cachedStart + cachedLen);
    // eslint-disable-next-line unicorn/no-new-array
    const strCache = new Array<string | undefined>(strCount);
    return {
      nodeVersion,
      strBig,
      strOffsets,
      strCache,
      fragKeySlots,
      poolOffsets,
      poolWords,
      poolNums,
      fragMeta,
      fragRefOffsets,
      fragRefSlots,
      bundleJs,
      v8CachedData,
      rawMetaBytes,
      extraMetaJson,
      rawExtraMetaBytes,
    };
  } catch {
    return undefined;
  }
};

export const saveCompiledFragmentsImage = (
  key: string,
  image: CompiledFragmentsImage,
  overwrite = false,
): void => {
  if (!areModuleUnitsEnabled()) return;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tlj`);
  try {
    if (!overwrite && builtins.fs.existsSync(filePath)) return;
    const metaBytes = encodeBinaryFragmentsMeta(image.refPool, image.fragments);
    const extraMetaBytes =
      image.extraMetaJson !== undefined && image.extraMetaJson.length > 0
        ? encodeUtf8(image.extraMetaJson)
        : new Uint8Array(0);
    const bundleBytes = encodeUtf8(image.bundleJs);
    writeBinaryFragmentsFile(
      builtins,
      filePath,
      image.nodeVersion,
      metaBytes,
      extraMetaBytes,
      bundleBytes,
      image.v8CachedData,
    );
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

export const saveCompiledFragmentsCachedData = (
  key: string,
  loaded: BinaryFragmentsImage,
  nodeVersion: string,
  v8CachedData: Uint8Array,
): void => {
  if (!areModuleUnitsEnabled()) return;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tlj`);
  try {
    const bundleBytes = encodeUtf8(loaded.bundleJs);
    writeBinaryFragmentsFile(
      builtins,
      filePath,
      nodeVersion,
      loaded.rawMetaBytes,
      loaded.rawExtraMetaBytes,
      bundleBytes,
      v8CachedData,
    );
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

const pendingFragmentFlushers = new Set<() => void>();

export const registerFragmentCacheFlusher = (flusher: () => void): void => {
  pendingFragmentFlushers.add(flusher);
};

export const flushPendingFragmentCaches = (): void => {
  if (pendingFragmentFlushers.size === 0) return;
  const flushers = [...pendingFragmentFlushers];
  pendingFragmentFlushers.clear();
  for (let i = 0; i < flushers.length; i++) {
    try {
      flushers[i]();
    } catch {
      // Best-effort cache write; ignore errors.
    }
  }
};

export interface StartupValuesImage {
  readonly entries: readonly (readonly [defId: number, name: string, moduleName: string])[];
  readonly words: Int32Array;
  readonly strings: string[];
  readonly count: number;
  readonly addedStrings: readonly string[];
  readonly valueFlags: number;
  readonly initialStateCount: number;
  readonly initialStateWidth: number;
}

export const computeStartupCacheKey = (
  programCodeCacheKey: string,
  configSignature: string,
): string | undefined => {
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  return builtins.crypto
    .createHash("sha256")
    .update("tls1\0")
    .update(programCodeCacheKey)
    .update("\0")
    .update(configSignature)
    .digest("hex");
};

export const loadStartupValuesImage = (key: string): StartupValuesImage | undefined => {
  if (!areModuleUnitsEnabled()) return undefined;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return undefined;
  const filePath = builtins.path.join(getUnitDir(builtins), `${key}.tls`);
  try {
    const raw = builtins.fs.readFileSync(filePath);
    if (raw.byteLength < 28) return undefined;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (view.getInt32(0, true) !== STARTUP_MAGIC) return undefined;
    if (view.getInt32(4, true) !== UNIT_FORMAT_VERSION) return undefined;
    const metaLen = view.getInt32(8, true);
    const wordsCount = view.getInt32(12, true);
    const totalStrings = view.getInt32(16, true);
    const blobLen = view.getInt32(20, true);
    const isUtf16 = view.getInt32(24, true) !== 0;
    if (metaLen < 0 || wordsCount < 0 || totalStrings < 0 || blobLen < 0) return undefined;
    let pos = 28;
    if (pos + metaLen > raw.byteLength) return undefined;
    const meta: unknown = JSON.parse(decodeUtf8(raw, pos, metaLen));
    if (typeof meta !== "object" || meta === null) return undefined;
    const record = meta as { e?: unknown; c?: unknown; f?: unknown; is?: unknown; iw?: unknown };
    if (!Array.isArray(record.e) || typeof record.c !== "number") return undefined;
    pos = align4(pos + metaLen);
    if (pos + wordsCount * 4 > raw.byteLength) return undefined;
    const words = readInt32Slice(raw, pos, wordsCount);
    pos += wordsCount * 4;
    const decoded = decodeStringGroups(raw, pos, 2, totalStrings, blobLen, isUtf16);
    return {
      entries: record.e as readonly (readonly [number, string, string])[],
      words,
      strings: decoded.groups[0],
      count: record.c,
      addedStrings: decoded.groups[1],
      valueFlags: typeof record.f === "number" ? record.f : 0,
      initialStateCount: typeof record.is === "number" ? record.is : 0,
      initialStateWidth: typeof record.iw === "number" ? record.iw : 0,
    };
  } catch {
    return undefined;
  }
};

export const saveStartupValuesImage = (key: string, image: StartupValuesImage): void => {
  if (!areModuleUnitsEnabled()) return;
  const builtins = getDiskBuiltins();
  if (builtins === undefined) return;
  const dir = getUnitDir(builtins);
  if (!ensureDir(builtins, dir)) return;
  const filePath = builtins.path.join(dir, `${key}.tls`);
  try {
    if (builtins.fs.existsSync(filePath)) return;
    const metaBytes = encodeUtf8(
      JSON.stringify({
        e: image.entries,
        c: image.count,
        f: image.valueFlags,
        is: image.initialStateCount,
        iw: image.initialStateWidth,
      }),
    );
    const encodedStrings = encodeStringGroups([image.strings, image.addedStrings]);
    const totalSize =
      align4(28 + metaBytes.byteLength) +
      image.words.byteLength +
      encodedStrings.groupCounts.byteLength +
      encodedStrings.lengths.byteLength +
      align4(encodedStrings.blob.byteLength);
    const out = new Uint8Array(totalSize);
    const view = new DataView(out.buffer);
    view.setInt32(0, STARTUP_MAGIC, true);
    view.setInt32(4, UNIT_FORMAT_VERSION, true);
    view.setInt32(8, metaBytes.byteLength, true);
    view.setInt32(12, image.words.length, true);
    view.setInt32(16, encodedStrings.lengths.length, true);
    view.setInt32(20, encodedStrings.blob.byteLength, true);
    view.setInt32(24, encodedStrings.isUtf16 ? 1 : 0, true);
    out.set(metaBytes, 28);
    let pos = align4(28 + metaBytes.byteLength);
    out.set(
      new Uint8Array(image.words.buffer, image.words.byteOffset, image.words.byteLength),
      pos,
    );
    pos += image.words.byteLength;
    out.set(
      new Uint8Array(
        encodedStrings.groupCounts.buffer,
        encodedStrings.groupCounts.byteOffset,
        encodedStrings.groupCounts.byteLength,
      ),
      pos,
    );
    pos += encodedStrings.groupCounts.byteLength;
    out.set(
      new Uint8Array(
        encodedStrings.lengths.buffer,
        encodedStrings.lengths.byteOffset,
        encodedStrings.lengths.byteLength,
      ),
      pos,
    );
    pos += encodedStrings.lengths.byteLength;
    out.set(encodedStrings.blob, pos);
    writeAtomic(builtins, filePath, out);
  } catch {
    // Content-addressed store is best-effort; ignore disk errors.
  }
};

export const clearMemoryModuleUnits = (): void => {
  memoryUnits.clear();
  memoryMeta.clear();
  memoryPrograms.clear();
  lastMemoryProgramKey = undefined;
  lastMemoryProgram = undefined;
  memoryFacts.clear();
  memoryDom.clear();
};
