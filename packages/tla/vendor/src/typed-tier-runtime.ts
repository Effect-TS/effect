import { advancePermutation } from "./permutation";

export type Plain = number | boolean | Plain[];

export interface Cursor {
  data: Uint8Array;
  position: number;
}

export interface Arena {
  pages: Uint8Array[];
  ends: number[];
  spares: Uint8Array[];
  data: Uint8Array;
  words: Int32Array;
  size: number;
  start: number;
}

export interface RecPoolData {
  records: Plain[][];
  keys: Int32Array;
  lens: Uint8Array;
  order: Int32Array;
  ranks: Int32Array;
  slots: Int32Array;
  fpExt: Int32Array;
  fpChunkMode: number;
  fullLen: Int32Array;
  fullExt: Int32Array;
  nibLen: Int32Array;
  nibExt: Int32Array;
  runLengths: number[];
  runTables: Int32Array[];
  count: number;
  maxLen: number;
}

export interface KeyPosition {
  key: Plain;
  position: number;
}

export interface LiveBinding {
  template: number;
  bound: Plain[];
}

export interface CodeInputs {
  constants: Plain[];
  constantSets: Map<number, Plain[]>[];
  bitmaps: Uint8Array[];
  ranks: Int32Array;
  rankOrder: Int32Array;
  indexes: Int32Array[];
  lookups: Map<number, KeyPosition[]>[];
  atoms: Int32Array[];
  preimages: Int32Array[];
  valueCount: number;
}

export interface SpecCode {
  source: string;
  inputs: CodeInputs;
}

export interface FingerprintTables {
  H0: Int32Array;
  H1: Int32Array;
  H2: Int32Array;
  H3: Int32Array;
  L0: Int32Array;
  L1: Int32Array;
  L2: Int32Array;
  L3: Int32Array;
}

export interface FingerprinterCode {
  source: string;
  tables: FingerprintTables;
  atoms: Int32Array;
  domains: Int32Array[];
  zeroRuns: Int32Array[];
  ranks: Int32Array;
  rankOrder: Int32Array;
}

export interface StateTable {
  hashes: Int32Array;
  sharedHashes?: Int32Array<SharedArrayBuffer>;
  indices: Int32Array;
  mask: number;
  zeroIndex: number;
}

export interface FastEmitContext {
  table: StateTable;
  keys: Arena;
  hasTableIndices: boolean;
  statistics: { generated: number; distinct: number; depth: number };
  expansion: { successors: number; newStates: number };
  level: { depth: number; end: number };
  expanding: { state: Plain[]; index: number };
  violations: { state: Plain[]; queued: number; composed: number }[];
  growTable: (table: StateTable) => void;
}

export interface WorkerEmitContext {
  sent: HashSetTable;
  sentCount: number;
  coordHashes: Int32Array<SharedArrayBuffer> | undefined;
  coordMask: number;
  records: { data: Int32Array<SharedArrayBuffer>; size: number };
  bytes: { data: Uint8Array<SharedArrayBuffer>; size: number };
  parent: Plain[];
  successors: number;
  isFailed: boolean;
  growSent: (table: HashSetTable) => void;
  growRecords: (words: { data: Int32Array<SharedArrayBuffer>; size: number }) => void;
  growBytes: (bytes: { data: Uint8Array<SharedArrayBuffer>; size: number }) => void;
}

export interface CompiledSpec {
  init: ((emit: (state: Plain[]) => void) => void) | undefined;
  next: (state: Plain[], emit: (successor: Plain[], isUnchanged: boolean) => void) => void;
  invariants: ((state: Plain[], parent?: Plain[]) => boolean)[];
  actionProperties: ((state: Plain[]) => (next: Plain[]) => boolean) | undefined;
  liveAtoms: ((state: Plain[], next: Plain[], bound: Plain[]) => boolean)[];
  liveBindings: LiveBinding[];
  liveStep: (state: Plain[], next: Plain[], results: Int8Array) => void;
  liveChanges: ((state: Plain[], next: Plain[]) => boolean)[];
  taken: Int32Array;
  // TLC counts the states that the first action of A \cdot B reaches as generated.
  composed: Int32Array;
  constraints: ((state: Plain[], parent?: Plain[]) => boolean)[];
  actionConstraints: ((state: Plain[], next: Plain[]) => boolean)[];
  encode: (state: Plain[], arena: Arena) => void;
  hash: (state: Plain[], arena: Arena, hash: Int32Array) => void;
  createFastEmit?: (context: FastEmitContext) => (successor: Plain[], isUnchanged: boolean) => void;
  createFastNext?: (context: FastEmitContext) => (state: Plain[]) => void;
  createWorkerEmit?: (
    context: WorkerEmitContext,
  ) => (successor: Plain[], isUnchanged: boolean) => void;
  createWorkerNext?: (context: WorkerEmitContext) => (state: Plain[]) => void;
  decode: (cursor: Cursor) => Plain[];
  writeKey: (state: Plain[], arena: Arena) => void;
  // The smallest image of a state, in the order TLC compares states in.
  represent: (state: Plain[]) => Plain[];
  code: SpecCode;
  workerSource?: string;
}

export interface TypedWorkerProgram {
  code: SpecCode;
  fingerprinter: FingerprinterCode | undefined;
  isEncoded: boolean;
  isImaged: boolean;
  isDeadlockChecked: boolean;
  maximumSetSize?: number;
}

export interface TypedChunk {
  kind: "chunk";
  first: number;
  count: number;
  depth: number;
  bytes: Uint8Array<SharedArrayBuffer>;
  coordHashes?: Int32Array<SharedArrayBuffer>;
  coordMask?: number;
  recycledRecords?: Int32Array<SharedArrayBuffer>;
  recycledBytes?: Uint8Array<SharedArrayBuffer>;
}

export interface TypedChunkResult {
  first: number;
  isFailed: boolean;
  records: Int32Array<SharedArrayBuffer>;
  bytes: Uint8Array<SharedArrayBuffer>;
  inputBytes: Uint8Array<SharedArrayBuffer>;
}

export interface Orbits {
  atoms: Int32Array;
  starts: Int32Array;
  order: Int32Array;
  images: Int32Array;
  first: number;
}

export interface HashSetTable {
  slots: Int32Array;
  mask: number;
  hasZero: boolean;
}

export const UNSUPPORTED = { reason: "unsupported" };
export const DEOPT = { reason: "deopt" };
export const WIDE = { reason: "wide" };
export const REC_WIDE = { reason: "rec-wide" };
export const FN_WIDE = { reason: "fn-wide" };
export const SPARSE = { reason: "sparse" };

export const ATOM_BASE = 2 ** 32;
export const MAXIMUM_SUBSET_BASE = 20;
export const MAXIMUM_SELECTION_BITS = 30;
export const MAXIMUM_MOVES_PER_ELEMENT = 8;
export const MAXIMUM_SEQUENCES = 1 << 20;
export const MASK_BITS = 31;
export const MAXIMUM_INTEGER = 2147483647;
export const MINIMUM_INTEGER = -2147483648;
export const MAXIMUM_ARRAY_LENGTH = 2 ** 27;
export const PAGE_SIZE = 1 << 24;
export const RESERVED_BYTES = 1 << 18;
const REC_POOL_SLOTS = 64;
const REC_POOL_MASK = REC_POOL_SLOTS - 1;
const MINIMUM_SORTED_IMAGES = 24;

let activeMaximumSetSize = 1_000_000;
let activeIntervalSize = (low: number, high: number) => {
  const size = Math.max(0, high - low + 1);
  if (size > MAXIMUM_INTEGER) throw DEOPT;
  return size;
};
let activeGetMaximumSetSize = () => activeMaximumSetSize;
let activeGetZeroRunTable: ((length: number) => Int32Array | undefined) | undefined;
let activeGetZeroRunTableBatch:
  | ((lengths: readonly number[]) => Map<number, Int32Array>)
  | undefined;
let activeGetExtension: ((value: unknown) => readonly number[]) | undefined;
let activeCombineExtensions:
  | ((
      firstLen: number,
      firstHigh: number,
      firstLow: number,
      secondLen: number,
      secondHigh: number,
      secondLow: number,
    ) => [number, number, number])
  | undefined;
let activeGetSetHeaderExtension: ((length: number) => [number, number, number]) | undefined;

export const configureTypedTierRuntime = (hooks: {
  getMaximumSetSize: () => number;
  getIntervalSize: (low: number, high: number) => number;
  getZeroRunTable: (length: number) => Int32Array | undefined;
  getZeroRunTableBatch: (lengths: readonly number[]) => Map<number, Int32Array>;
  getExtension: (value: unknown) => readonly number[];
  combineExtensions: (
    firstLen: number,
    firstHigh: number,
    firstLow: number,
    secondLen: number,
    secondHigh: number,
    secondLow: number,
  ) => [number, number, number];
  getSetHeaderExtension: (length: number) => [number, number, number];
}) => {
  activeGetMaximumSetSize = hooks.getMaximumSetSize;
  activeIntervalSize = hooks.getIntervalSize;
  activeGetZeroRunTable = hooks.getZeroRunTable;
  activeGetZeroRunTableBatch = hooks.getZeroRunTableBatch;
  activeGetExtension = hooks.getExtension;
  activeCombineExtensions = hooks.combineExtensions;
  activeGetSetHeaderExtension = hooks.getSetHeaderExtension;
};

const invertBits = (value: number) => ~value & (0x7fffffff >> (Math.clz32(value) - 1));
const shiftRight = (value: number, shift: number) => (value >>> shift) | 0;

export const countBits = (mask: number) => {
  let x = mask - ((mask >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

export const findMaskKey = (mask: number, key: number) =>
  key >= 0 && key < MASK_BITS && ((mask >>> key) & 1) !== 0
    ? countBits(mask & ((1 << key) - 1))
    : -1;

export const fillRankByteTable = (
  table: Int32Array,
  ranks: Int32Array,
  count: number,
  bitOffset: number,
) => {
  table[0] = 0;
  for (let mask = 1; mask < 256; mask++) {
    const bit = 31 - Math.clz32(mask & -mask);
    const id = bitOffset + bit;
    table[mask] = table[mask & (mask - 1)] | (id < count ? 1 << ranks[id] : 0);
  }
};

export const toKeyInt = (value: Plain): number =>
  value === true ? 1 : value === false ? 0 : (value as number) | 0;

export class RecPool {
  records: Plain[][];
  keys: Int32Array;
  lens: Uint8Array;
  order: Int32Array;
  ranks: Int32Array;
  slots: Int32Array;
  fpExt: Int32Array;
  rankTable0: Int32Array;
  rankTable1: Int32Array;
  rankTable2: Int32Array;
  rankTable3: Int32Array;
  rankFpExt: Int32Array;
  rankFpLen: Int32Array;
  rankRuns: (Int32Array | undefined)[];
  fast2: Int32Array;
  fast3: Int32Array;
  fpChunkMode: number;
  fpDirty: boolean;
  fullLen: Int32Array;
  fullExt: Int32Array;
  fullRuns: (Int32Array | undefined)[];
  nibLen: Int32Array;
  nibExt: Int32Array;
  nibRuns: (Int32Array | undefined)[];
  runLengths: number[];
  runTables: Int32Array[];
  count: number;
  maxLen: number;
  frozen: boolean;
  readonly #compare: ((left: Plain[], right: Plain[]) => number) | undefined;
  readValue: ((plain: Plain) => unknown) | undefined;

  constructor(
    maxLen: number,
    compare?: (left: Plain[], right: Plain[]) => number,
    data?: RecPoolData,
  ) {
    this.#compare = compare;
    this.rankTable0 = new Int32Array(256);
    this.rankTable1 = new Int32Array(256);
    this.rankTable2 = new Int32Array(256);
    this.rankTable3 = new Int32Array(256);
    this.rankFpExt = new Int32Array(MASK_BITS * 2);
    this.rankFpLen = new Int32Array(MASK_BITS);
    this.rankRuns = Array.from({ length: MASK_BITS }, () => undefined);
    this.fast2 = new Int32Array(128);
    this.fast3 = new Int32Array(1024);
    this.fpChunkMode = 0;
    this.fpDirty = false;
    this.fullLen = new Int32Array(0);
    this.fullExt = new Int32Array(0);
    this.fullRuns = [];
    this.nibLen = new Int32Array(0);
    this.nibExt = new Int32Array(0);
    this.nibRuns = [];
    if (data !== undefined) {
      this.records = data.records;
      this.keys = data.keys;
      this.lens = data.lens;
      this.order = data.order;
      this.ranks = data.ranks;
      this.slots = data.slots;
      this.fpExt = data.fpExt;
      this.runLengths = data.runLengths;
      this.runTables = data.runTables;
      this.count = data.count;
      this.maxLen = data.maxLen;
      this.frozen = true;
      this.#rebuildRanks(false);
      for (let id = 0; id < this.count; id++) {
        const record = this.records[id];
        if (record.length === 2) {
          const a = record[0];
          const b = record[1];
          if (typeof a === "number" && typeof b === "number" && a >>> 0 < 4 && b >>> 0 < 32) {
            this.fast2[(a << 5) | b] = 1 << id;
          }
        } else if (record.length === 3) {
          const a = record[0];
          const b = record[1];
          const c = record[2];
          if (
            typeof a === "number" &&
            typeof b === "number" &&
            typeof c === "number" &&
            a >>> 0 < 4 &&
            b >>> 0 < 16 &&
            c >>> 0 < 16
          ) {
            this.fast3[(a << 8) | (b << 4) | c] = 1 << id;
          }
        }
      }
      this.fpChunkMode = data.fpChunkMode;
      this.fullLen = data.fullLen;
      this.fullExt = data.fullExt;
      this.nibLen = data.nibLen;
      this.nibExt = data.nibExt;
      if (this.fpChunkMode === 1) {
        this.fullRuns = Array.from({ length: this.fullLen.length }, (_v, idx) =>
          this.fullLen[idx] >= 8 ? this.#getRunTable(this.fullLen[idx], false) : undefined,
        );
      } else if (this.fpChunkMode === 2) {
        this.nibRuns = Array.from({ length: this.nibLen.length }, (_v, idx) =>
          this.nibLen[idx] >= 8 ? this.#getRunTable(this.nibLen[idx], false) : undefined,
        );
      }
      this.fpDirty = false;
    } else {
      this.records = [];
      this.maxLen = Math.max(1, maxLen);
      this.keys = new Int32Array(MASK_BITS * this.maxLen);
      this.lens = new Uint8Array(MASK_BITS);
      this.order = new Int32Array(MASK_BITS);
      this.ranks = new Int32Array(MASK_BITS);
      this.slots = new Int32Array(REC_POOL_SLOTS).fill(-1);
      this.fpExt = new Int32Array(MASK_BITS * 3);
      this.runLengths = [];
      this.runTables = [];
      this.count = 0;
      this.frozen = false;
    }
  }

  getWorkerData(): RecPoolData {
    if (this.readValue !== undefined && this.fpDirty) this.ensureChunkTables();
    return {
      records: this.records,
      keys: this.keys,
      lens: this.lens,
      order: this.order,
      ranks: this.ranks,
      slots: this.slots,
      fpExt: this.fpExt,
      fpChunkMode: this.fpChunkMode,
      fullLen: this.fullLen,
      fullExt: this.fullExt,
      nibLen: this.nibLen,
      nibExt: this.nibExt,
      runLengths: this.runLengths,
      runTables: this.runTables,
      count: this.count,
      maxLen: this.maxLen,
    };
  }

  #ensureRunTablesBatch(lengths: readonly number[]) {
    if (activeGetZeroRunTableBatch === undefined) return;
    const missing: number[] = [];
    for (let index = 0; index < lengths.length; index++) {
      const length = lengths[index];
      if (length < 8 || length > 512) continue;
      let found = false;
      for (let existing = 0; existing < this.runLengths.length; existing++) {
        if (this.runLengths[existing] === length) {
          found = true;
          break;
        }
      }
      if (!found) missing.push(length);
    }
    if (missing.length === 0) return;
    const batch = activeGetZeroRunTableBatch(missing);
    for (const [length, table] of batch) {
      this.runLengths.push(length);
      this.runTables.push(table);
    }
  }

  ensureChunkTables() {
    this.fpDirty = false;
    const count = this.count;
    if (count === 0) {
      this.fpChunkMode = 0;
      return;
    }
    if (activeCombineExtensions === undefined || activeGetSetHeaderExtension === undefined) {
      this.fpChunkMode = 3;
      return;
    }
    const combine = activeCombineExtensions;
    const rankFpLen = this.rankFpLen;
    const rankFpExt = this.rankFpExt;
    for (let rank = 0; rank < count; rank++) {
      if (rankFpLen[rank] === 0) {
        this.fpChunkMode = 3;
        return;
      }
    }
    if (count <= 10) {
      const size = 1 << count;
      const rankedLen = new Int32Array(size);
      const rankedExt = new Int32Array(size * 2);
      const distinct = new Set<number>();
      let maxTotalLen = 5;
      for (let rm = 1; rm < size; rm++) {
        const highBit = 31 - Math.clz32(rm);
        const prev = rm ^ (1 << highBit);
        const elemLen = rankFpLen[highBit];
        const elemHigh = rankFpExt[highBit << 1];
        const elemLow = rankFpExt[(highBit << 1) | 1];
        if (prev === 0) {
          rankedLen[rm] = elemLen;
          rankedExt[rm << 1] = elemHigh;
          rankedExt[(rm << 1) | 1] = elemLow;
        } else {
          const ext = combine(
            rankedLen[prev],
            rankedExt[prev << 1],
            rankedExt[(prev << 1) | 1],
            elemLen,
            elemHigh,
            elemLow,
          );
          rankedLen[rm] = ext[0];
          rankedExt[rm << 1] = ext[1];
          rankedExt[(rm << 1) | 1] = ext[2];
        }
        const total = 5 + rankedLen[rm];
        distinct.add(total);
        if (total > maxTotalLen) maxTotalLen = total;
      }
      if (distinct.size <= 64 && maxTotalLen <= 512) {
        this.#ensureRunTablesBatch([...distinct]);
        const headers: [number, number, number][] = [];
        for (let bits = 0; bits <= count; bits++) {
          headers.push(activeGetSetHeaderExtension(bits));
        }
        const fullLen = new Int32Array(size);
        const fullExt = new Int32Array(size * 2);
        const fullRuns: (Int32Array | undefined)[] = Array.from({ length: size }, () => undefined);
        const rankTable0 = this.rankTable0;
        const rankTable1 = this.rankTable1;
        for (let raw = 0; raw < size; raw++) {
          const header = headers[countBits(raw)];
          const rm = raw < 256 ? rankTable0[raw] : rankTable0[raw & 255] | rankTable1[raw >>> 8];
          if (rm === 0) {
            fullLen[raw] = header[0];
            fullExt[raw << 1] = header[1];
            fullExt[(raw << 1) | 1] = header[2];
          } else {
            const ext = combine(
              header[0],
              header[1],
              header[2],
              rankedLen[rm],
              rankedExt[rm << 1],
              rankedExt[(rm << 1) | 1],
            );
            fullLen[raw] = ext[0];
            fullExt[raw << 1] = ext[1];
            fullExt[(raw << 1) | 1] = ext[2];
            fullRuns[raw] = this.#getRunTable(ext[0], false);
          }
        }
        this.fullLen = fullLen;
        this.fullExt = fullExt;
        this.fullRuns = fullRuns;
        this.fpChunkMode = 1;
        return;
      }
    }
    const nibbleCount = (count + 3) >> 2;
    const totalSlots = nibbleCount * 16;
    const nibLen = new Int32Array(totalSlots);
    const nibExt = new Int32Array(totalSlots * 2);
    const distinct = new Set<number>();
    for (let group = 0; group < nibbleCount; group++) {
      const rankBase = group * 4;
      const bits = Math.min(4, count - rankBase);
      const limit = 1 << bits;
      const slotBase = group * 16;
      for (let mask = 1; mask < limit; mask++) {
        const highBit = 31 - Math.clz32(mask);
        const prev = mask ^ (1 << highBit);
        const rank = rankBase + highBit;
        const elemLen = rankFpLen[rank];
        const elemHigh = rankFpExt[rank << 1];
        const elemLow = rankFpExt[(rank << 1) | 1];
        const slot = slotBase + mask;
        if (prev === 0) {
          nibLen[slot] = elemLen;
          nibExt[slot << 1] = elemHigh;
          nibExt[(slot << 1) | 1] = elemLow;
        } else {
          const prevSlot = slotBase + prev;
          const ext = combine(
            nibLen[prevSlot],
            nibExt[prevSlot << 1],
            nibExt[(prevSlot << 1) | 1],
            elemLen,
            elemHigh,
            elemLow,
          );
          nibLen[slot] = ext[0];
          nibExt[slot << 1] = ext[1];
          nibExt[(slot << 1) | 1] = ext[2];
        }
        if (nibLen[slot] >= 8 && nibLen[slot] <= 512) distinct.add(nibLen[slot]);
      }
    }
    this.#ensureRunTablesBatch([...distinct]);
    const nibRuns: (Int32Array | undefined)[] = Array.from({ length: totalSlots }, (_v, idx) =>
      nibLen[idx] >= 8 ? this.#getRunTable(nibLen[idx], false) : undefined,
    );
    this.nibLen = nibLen;
    this.nibExt = nibExt;
    this.nibRuns = nibRuns;
    this.fpChunkMode = 2;
  }

  #getRunTable(length: number, allowCreate: boolean): Int32Array | undefined {
    if (length < 8) return undefined;
    for (let index = 0; index < this.runLengths.length; index++) {
      if (this.runLengths[index] === length) return this.runTables[index];
    }
    if (!allowCreate || activeGetZeroRunTable === undefined) return undefined;
    const table = activeGetZeroRunTable(length);
    if (table === undefined) return undefined;
    this.runLengths.push(length);
    this.runTables.push(table);
    return table;
  }

  #rebuildRanks(allowCreate: boolean) {
    const count = this.count;
    fillRankByteTable(this.rankTable0, this.ranks, count, 0);
    if (count > 8) fillRankByteTable(this.rankTable1, this.ranks, count, 8);
    if (count > 16) fillRankByteTable(this.rankTable2, this.ranks, count, 16);
    if (count > 24) fillRankByteTable(this.rankTable3, this.ranks, count, 24);
    for (let rank = 0; rank < count; rank++) {
      const id = this.order[rank];
      const base = id * 3;
      const byteLen = this.fpExt[base];
      this.rankFpLen[rank] = byteLen;
      this.rankFpExt[rank << 1] = this.fpExt[base + 1];
      this.rankFpExt[(rank << 1) | 1] = this.fpExt[base + 2];
      this.rankRuns[rank] = byteLen > 0 ? this.#getRunTable(byteLen, allowCreate) : undefined;
    }
  }

  ensureFingerprints(readValue: (plain: Plain) => unknown, runs: Set<number>) {
    this.readValue = readValue;
    let longest = 0;
    for (let id = 0; id < this.count; id++) {
      if (this.fpExt[id * 3] === 0 && activeGetExtension !== undefined) {
        const ext = activeGetExtension(readValue(this.records[id]));
        this.fpExt[id * 3] = ext[0];
        this.fpExt[id * 3 + 1] = ext[1];
        this.fpExt[id * 3 + 2] = ext[2];
      }
      const byteLen = this.fpExt[id * 3];
      runs.add(byteLen);
      if (byteLen > longest) longest = byteLen;
    }
    this.#rebuildRanks(true);
    this.fpDirty = true;
    return longest;
  }

  #insert(record: Plain[], hash: number): number {
    if (this.frozen || this.count >= MASK_BITS || this.#compare === undefined) throw REC_WIDE;
    const id = this.count++;
    const length = record.length;
    this.records.push(record);
    this.lens[id] = length;
    const base = id * this.maxLen;
    for (let index = 0; index < length; index++) this.keys[base + index] = toKeyInt(record[index]);
    let slot = hash & REC_POOL_MASK;
    while (this.slots[slot] !== -1) slot = (slot + 1) & REC_POOL_MASK;
    this.slots[slot] = id;
    if (length === 2) {
      const a = record[0];
      const b = record[1];
      if (typeof a === "number" && typeof b === "number" && a >>> 0 < 4 && b >>> 0 < 32) {
        this.fast2[(a << 5) | b] = 1 << id;
      }
    } else if (length === 3) {
      const a = record[0];
      const b = record[1];
      const c = record[2];
      if (
        typeof a === "number" &&
        typeof b === "number" &&
        typeof c === "number" &&
        a >>> 0 < 4 &&
        b >>> 0 < 16 &&
        c >>> 0 < 16
      ) {
        this.fast3[(a << 8) | (b << 4) | c] = 1 << id;
      }
    }
    let position = id;
    while (position > 0 && this.#compare(record, this.records[this.order[position - 1]]) < 0) {
      const moved = this.order[position - 1];
      this.order[position] = moved;
      this.ranks[moved] = position;
      position--;
    }
    this.order[position] = id;
    this.ranks[id] = position;
    if (this.readValue !== undefined && activeGetExtension !== undefined) {
      const ext = activeGetExtension(this.readValue(record));
      this.fpExt[id * 3] = ext[0];
      this.fpExt[id * 3 + 1] = ext[1];
      this.fpExt[id * 3 + 2] = ext[2];
    }
    this.#rebuildRanks(true);
    this.fpDirty = true;
    return id;
  }

  lookup(record: Plain[]): number {
    const length = record.length;
    let hash = length;
    for (let index = 0; index < length; index++) {
      hash = Math.imul(hash ^ toKeyInt(record[index]), 0x01000193);
    }
    const slots = this.slots;
    const keys = this.keys;
    const lens = this.lens;
    const stride = this.maxLen;
    for (let slot = hash & REC_POOL_MASK; ; slot = (slot + 1) & REC_POOL_MASK) {
      const id = slots[slot];
      if (id === -1) return -1;
      if (lens[id] !== length) continue;
      const base = id * stride;
      let match = true;
      for (let index = 0; index < length; index++) {
        if (keys[base + index] !== toKeyInt(record[index])) {
          match = false;
          break;
        }
      }
      if (match) return id;
    }
  }

  lookup2(first: Plain, second: Plain): number {
    const firstKey = toKeyInt(first);
    const secondKey = toKeyInt(second);
    const hash = Math.imul(Math.imul(2 ^ firstKey, 0x01000193) ^ secondKey, 0x01000193);
    const slots = this.slots;
    const keys = this.keys;
    const lens = this.lens;
    const stride = this.maxLen;
    for (let slot = hash & REC_POOL_MASK; ; slot = (slot + 1) & REC_POOL_MASK) {
      const id = slots[slot];
      if (id === -1) return -1;
      const base = id * stride;
      if (lens[id] === 2 && keys[base] === firstKey && keys[base + 1] === secondKey) return id;
    }
  }

  lookup3(first: Plain, second: Plain, third: Plain): number {
    const firstKey = toKeyInt(first);
    const secondKey = toKeyInt(second);
    const thirdKey = toKeyInt(third);
    const hash = Math.imul(
      Math.imul(Math.imul(3 ^ firstKey, 0x01000193) ^ secondKey, 0x01000193) ^ thirdKey,
      0x01000193,
    );
    const slots = this.slots;
    const keys = this.keys;
    const lens = this.lens;
    const stride = this.maxLen;
    for (let slot = hash & REC_POOL_MASK; ; slot = (slot + 1) & REC_POOL_MASK) {
      const id = slots[slot];
      if (id === -1) return -1;
      const base = id * stride;
      if (
        lens[id] === 3 &&
        keys[base] === firstKey &&
        keys[base + 1] === secondKey &&
        keys[base + 2] === thirdKey
      ) {
        return id;
      }
    }
  }

  has(mask: number, record: Plain[]): boolean {
    if (mask === 0) return false;
    const id = this.lookup(record);
    return id !== -1 && ((mask >>> id) & 1) !== 0;
  }

  has2(mask: number, first: Plain, second: Plain): boolean {
    if (mask === 0) return false;
    if (
      typeof first === "number" &&
      typeof second === "number" &&
      first >>> 0 < 4 &&
      second >>> 0 < 32
    ) {
      return (mask & this.fast2[(first << 5) | second]) !== 0;
    }
    const id = this.lookup2(first, second);
    return id !== -1 && ((mask >>> id) & 1) !== 0;
  }

  has3(mask: number, first: Plain, second: Plain, third: Plain): boolean {
    if (mask === 0) return false;
    if (
      typeof first === "number" &&
      typeof second === "number" &&
      typeof third === "number" &&
      first >>> 0 < 4 &&
      second >>> 0 < 16 &&
      third >>> 0 < 16
    ) {
      return (mask & this.fast3[(first << 8) | (second << 4) | third]) !== 0;
    }
    const id = this.lookup3(first, second, third);
    return id !== -1 && ((mask >>> id) & 1) !== 0;
  }

  maskOf(record: Plain[]): number {
    const id = this.lookup(record);
    return id === -1 ? 0 : 1 << id;
  }

  maskOf2(first: Plain, second: Plain): number {
    if (
      typeof first === "number" &&
      typeof second === "number" &&
      first >>> 0 < 4 &&
      second >>> 0 < 32
    ) {
      return this.fast2[(first << 5) | second];
    }
    const id = this.lookup2(first, second);
    return id === -1 ? 0 : 1 << id;
  }

  maskOf3(first: Plain, second: Plain, third: Plain): number {
    if (
      typeof first === "number" &&
      typeof second === "number" &&
      typeof third === "number" &&
      first >>> 0 < 4 &&
      second >>> 0 < 16 &&
      third >>> 0 < 16
    ) {
      return this.fast3[(first << 8) | (second << 4) | third];
    }
    const id = this.lookup3(first, second, third);
    return id === -1 ? 0 : 1 << id;
  }

  bit(record: Plain[]): number {
    const existing = this.lookup(record);
    if (existing !== -1) return 1 << existing;
    const length = record.length;
    let hash = length;
    for (let index = 0; index < length; index++) {
      hash = Math.imul(hash ^ toKeyInt(record[index]), 0x01000193);
    }
    return 1 << this.#insert(record, hash);
  }

  bit2(first: Plain, second: Plain): number {
    if (
      typeof first === "number" &&
      typeof second === "number" &&
      first >>> 0 < 4 &&
      second >>> 0 < 32
    ) {
      const bit = this.fast2[(first << 5) | second];
      if (bit !== 0) return bit;
    }
    const existing = this.lookup2(first, second);
    if (existing !== -1) return 1 << existing;
    const hash = Math.imul(
      Math.imul(2 ^ toKeyInt(first), 0x01000193) ^ toKeyInt(second),
      0x01000193,
    );
    return 1 << this.#insert([first, second], hash);
  }

  bit3(first: Plain, second: Plain, third: Plain): number {
    if (
      typeof first === "number" &&
      typeof second === "number" &&
      typeof third === "number" &&
      first >>> 0 < 4 &&
      second >>> 0 < 16 &&
      third >>> 0 < 16
    ) {
      const bit = this.fast3[(first << 8) | (second << 4) | third];
      if (bit !== 0) return bit;
    }
    const existing = this.lookup3(first, second, third);
    if (existing !== -1) return 1 << existing;
    const hash = Math.imul(
      Math.imul(Math.imul(3 ^ toKeyInt(first), 0x01000193) ^ toKeyInt(second), 0x01000193) ^
        toKeyInt(third),
      0x01000193,
    );
    return 1 << this.#insert([first, second, third], hash);
  }

  rankMask(mask: number): number {
    return mask < 256
      ? this.rankTable0[mask]
      : mask < 65536
        ? this.rankTable0[mask & 255] | this.rankTable1[mask >>> 8]
        : this.rankTable0[mask & 255] |
          this.rankTable1[(mask >>> 8) & 255] |
          this.rankTable2[(mask >>> 16) & 255] |
          this.rankTable3[mask >>> 24];
  }

  getFirstId(mask: number): number {
    const ranked = this.rankMask(mask);
    return this.order[31 - Math.clz32(ranked & -ranked)];
  }

  bitIds(mask: number): number[] {
    const ranked = this.rankMask(mask);
    const ids: number[] = [];
    const order = this.order;
    for (let rest = ranked; rest !== 0; rest &= rest - 1) {
      ids.push(order[31 - Math.clz32(rest & -rest)]);
    }
    return ids;
  }

  elements(mask: number): Plain[] {
    const ranked = this.rankMask(mask);
    const items: Plain[] = [];
    const order = this.order;
    const records = this.records;
    for (let rest = ranked; rest !== 0; rest &= rest - 1) {
      items.push(records[order[31 - Math.clz32(rest & -rest)]]);
    }
    return items;
  }

  compareMasks(left: number, right: number): number {
    if (left === right) return 0;
    return HELPERS.compareMasks(this.rankMask(left), this.rankMask(right));
  }

  subsetMasks(mask: number): number[] {
    const bits = this.bitIds(mask);
    return getSelections(bits.length).map((selection) => getSubsetMask(bits, selection));
  }
}

export const hashPlain = (plain: Plain): number => {
  if (!Array.isArray(plain)) return plain === true ? 1 : plain === false ? 0 : plain;
  let hash = plain.length;
  for (const item of plain) hash = Math.imul(hash ^ hashPlain(item), 0x01000193);
  return hash;
};

export const isSame = (left: Plain, right: Plain): boolean => {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const leftItem = left[index];
    const rightItem = right[index];
    if (leftItem !== rightItem && !isSame(leftItem, rightItem)) return false;
  }
  return true;
};

export const isKeyClash = (left: number[], right: number[]) =>
  left.length === right.length && left.length > 0 && left[0] >= ATOM_BASE !== right[0] >= ATOM_BASE;

export const getSubSeqLength = (target: Plain[], start: number, end: number) => {
  if (start > end) return 0;
  if (start < 1 || start > target.length || end > target.length) throw DEOPT;
  return end - start + 1;
};

export const checkInteger = (value: number) =>
  value > MAXIMUM_INTEGER || value < MINIMUM_INTEGER ? HELPERS.deopt() : value;

export const createArena = (): Arena => {
  const page = new Uint8Array(PAGE_SIZE);
  return {
    pages: [page],
    ends: [],
    spares: [],
    data: page,
    words: new Int32Array(page.buffer),
    size: 0,
    start: 0,
  };
};

export const addPage = (arena: Arena) => {
  const length = arena.size - arena.start;
  if (length + RESERVED_BYTES > PAGE_SIZE) throw DEOPT;
  const page = arena.spares.pop() ?? new Uint8Array(PAGE_SIZE);
  page.set(arena.data.subarray(arena.start, arena.size));
  arena.ends.push(arena.start);
  arena.pages.push(page);
  arena.data = page;
  arena.words = new Int32Array(page.buffer);
  arena.start = 0;
  arena.size = length;
};

export const writeVarint = (data: Uint8Array, offset: number, value: number) => {
  let zigzag = ((value << 1) ^ (value >> 31)) >>> 0;
  let cursor = offset;
  data[cursor++] = 128 | (zigzag & 127);
  zigzag >>>= 7;
  while (zigzag >= 128) {
    data[cursor++] = 128 | (zigzag & 127);
    zigzag >>>= 7;
  }
  data[cursor++] = zigzag;
  return cursor;
};

export const getNextSelection = (selection: number, all: number) => {
  const rest = ~selection & all;
  const lowest = rest & -rest;
  const ripple = rest + lowest;
  return ~((((ripple ^ rest) >>> 2) / lowest) | ripple) & all;
};

export const getSelections = (count: number) => {
  if (count > MAXIMUM_SUBSET_BASE || 2 ** count > activeGetMaximumSetSize()) throw DEOPT;
  const all = (1 << count) - 1;
  const selections = [0];
  for (let size = 1; size <= count; size++) {
    const last = (1 << size) - 1;
    let selection = last << (count - size);
    selections.push(selection);
    while (selection !== last) {
      selection = getNextSelection(selection, all);
      selections.push(selection);
    }
  }
  return selections;
};

export const getSubsetOf = (base: Plain[], selection: number) => {
  const subset: Plain[] = [];
  for (let rest = selection; rest !== 0;) {
    const bit = 31 - Math.clz32(rest);
    subset.push(base[base.length - 1 - bit]);
    rest ^= 1 << bit;
  }
  return subset;
};

export const getSubsetMask = (bits: number[], selection: number) => {
  let subset = 0;
  for (let rest = selection; rest !== 0; rest &= rest - 1) {
    subset |= 1 << bits[bits.length - 1 - (31 - Math.clz32(rest & -rest))];
  }
  return subset;
};

export const getBits = (mask: number) => {
  const bits: number[] = [];
  for (let bit = 0; bit < MASK_BITS; bit++) {
    if ((mask & (1 << bit)) !== 0) bits.push(bit);
  }
  return bits;
};

export const advanceOdometer = (positions: Int32Array, base: number) => {
  for (let index = positions.length - 1; index >= 0; index--) {
    positions[index]++;
    if (positions[index] < base) return true;
    positions[index] = 0;
  }
  return false;
};

export const mixHash = (hash: number) => {
  const mixed = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  const remixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return remixed ^ (remixed >>> 16);
};

export const hashWords = (words: Int32Array, start: number, end: number, hash: Int32Array) => {
  let first = 0x811c9dc5;
  let second = 0x9747b28c;
  for (let index = start; index < end; index++) {
    const word = words[index];
    const firstWord = Math.imul(word, 0xcc9e2d51);
    first ^= Math.imul((firstWord << 15) | (firstWord >>> 17), 0x1b873593);
    first = (Math.imul((first << 13) | (first >>> 19), 5) + 0xe6546b64) | 0;
    const secondWord = Math.imul(word, 0x85ebca77);
    second ^= Math.imul((secondWord << 13) | (secondWord >>> 19), 0xc2b2ae3d);
    second = (Math.imul((second << 17) | (second >>> 15), 9) + 0x27d4eb2f) | 0;
  }
  hash[0] = mixHash(first ^ (end - start));
  hash[1] = mixHash(second ^ (end - start));
};

export const hashBytes = (
  data: Uint8Array,
  start: number,
  end: number,
  firstSeed: number,
  secondSeed: number,
  hash: Int32Array,
) => {
  let first = firstSeed;
  let second = secondSeed;
  let index = start;
  for (; index + 4 <= end; index += 4) {
    const word =
      data[index] | (data[index + 1] << 8) | (data[index + 2] << 16) | (data[index + 3] << 24);
    const firstWord = Math.imul(word, 0xcc9e2d51);
    first ^= Math.imul((firstWord << 15) | (firstWord >>> 17), 0x1b873593);
    first = (Math.imul((first << 13) | (first >>> 19), 5) + 0xe6546b64) | 0;
    const secondWord = Math.imul(word, 0x85ebca77);
    second ^= Math.imul((secondWord << 13) | (secondWord >>> 19), 0xc2b2ae3d);
    second = (Math.imul((second << 17) | (second >>> 15), 9) + 0x27d4eb2f) | 0;
  }
  let tail = 0;
  for (let shift = 0; index < end; index++, shift += 8) tail |= data[index] << shift;
  const firstTail = Math.imul(tail, 0xcc9e2d51);
  first ^= Math.imul((firstTail << 15) | (firstTail >>> 17), 0x1b873593);
  const secondTail = Math.imul(tail, 0x85ebca77);
  second ^= Math.imul((secondTail << 13) | (secondTail >>> 19), 0xc2b2ae3d);
  hash[0] = mixHash(first ^ (end - start));
  hash[1] = mixHash(second ^ (end - start));
};

export const hashIntArray = (
  items: number[],
  firstSeed: number,
  secondSeed: number,
  hash: Int32Array,
) => {
  let first = firstSeed;
  let second = secondSeed;
  const length = items.length;
  for (let index = 0; index < length; index++) {
    const word = items[index];
    first = Math.imul(first ^ (first >>> 15) ^ word, 0x9e3779b1);
    second = Math.imul(second ^ (second >>> 13) ^ word, 0x85ebca77);
  }
  hash[0] = mixHash(first ^ length);
  hash[1] = mixHash(second ^ length ^ (first >>> 16));
};

export const hashBoolArray = (
  items: boolean[],
  firstSeed: number,
  secondSeed: number,
  hash: Int32Array,
) => {
  let first = firstSeed;
  let second = secondSeed;
  const length = items.length;
  for (let index = 0; index < length; index++) {
    const word = items[index] ? 1 : 0;
    first = Math.imul(first ^ (first >>> 15) ^ word, 0x9e3779b1);
    second = Math.imul(second ^ (second >>> 13) ^ word, 0x85ebca77);
  }
  hash[0] = mixHash(first ^ length);
  hash[1] = mixHash(second ^ length ^ (first >>> 16));
};

export const hashIntMatrix = (
  rows: number[][],
  firstSeed: number,
  secondSeed: number,
  hash: Int32Array,
) => {
  let first = firstSeed;
  let second = secondSeed;
  const count = rows.length;
  for (let rowIndex = 0; rowIndex < count; rowIndex++) {
    const row = rows[rowIndex];
    const rowLength = row.length;
    first = Math.imul(first ^ (first >>> 15) ^ rowLength, 0x9e3779b1);
    second = Math.imul(second ^ (second >>> 13) ^ rowLength, 0x85ebca77);
    for (let index = 0; index < rowLength; index++) {
      const word = row[index];
      first = Math.imul(first ^ (first >>> 15) ^ word, 0x9e3779b1);
      second = Math.imul(second ^ (second >>> 13) ^ word, 0x85ebca77);
    }
  }
  hash[0] = mixHash(first ^ count);
  hash[1] = mixHash(second ^ count ^ (first >>> 16));
};

const getArrangementRank = (arrangement: Int32Array, starts: Int32Array) => {
  let rank = 0;
  for (let orbit = 0; orbit + 1 < starts.length; orbit++) {
    const end = starts[orbit + 1];
    for (let index = starts[orbit]; index < end; index++) {
      let smaller = 0;
      for (let later = index + 1; later < end; later++) {
        if (arrangement[later] < arrangement[index]) smaller++;
      }
      rank = rank * (end - index) + smaller;
    }
  }
  return rank;
};

const permuteTies = (sums: Int32Array, order: Int32Array, starts: Int32Array) => {
  for (let orbit = starts.length - 2; orbit >= 0; orbit--) {
    for (let end = starts[orbit + 1]; end > starts[orbit];) {
      let start = end - 1;
      while (start > starts[orbit] && sums[order[start - 1]] === sums[order[end - 1]]) start--;
      if (end - start > 1 && advancePermutation(order, start, end)) return true;
      end = start;
    }
  }
  return false;
};

export const getFullOrbits = (preimages: Int32Array[]): Orbits | undefined => {
  if (preimages.length < MINIMUM_SORTED_IMAGES) return undefined;
  const moved = preimages[0];
  const roots = Int32Array.from({ length: Math.max(0, ...moved) + 1 }, (_value, atom) => atom);
  const findRoot = (atom: number): number =>
    roots[atom] === atom ? atom : (roots[atom] = findRoot(roots[atom]));
  for (const preimage of preimages) {
    for (let position = 0; position < preimage.length; position++) {
      const atom = preimage[position];
      roots[findRoot(atom)] = findRoot(moved[position]);
    }
  }
  const orbits = [...Map.groupBy(moved.keys(), (position) => findRoot(moved[position])).values()];
  const positions = orbits.flat();
  const starts = new Int32Array(orbits.length + 1);
  for (let index = 0; index < orbits.length; index++) {
    const orbit = orbits[index];
    starts[index + 1] = starts[index] + orbit.length;
  }
  const count = orbits.reduce(
    (product, orbit) =>
      orbit.reduce((factorial, _value, index) => factorial * (index + 1), product),
    1,
  );
  if (count !== preimages.length) return undefined;
  const images = new Int32Array(count).fill(-1);
  for (let image = 0; image < preimages.length; image++) {
    const preimage = preimages[image];
    const arrangement = Int32Array.from(positions, (position) => preimage[position]);
    images[getArrangementRank(arrangement, starts)] = image;
  }
  if (images.includes(-1)) return undefined;
  const atoms = Int32Array.from(positions, (position) => moved[position]);
  return { atoms, starts, order: new Int32Array(atoms.length), images, first: 0 };
};

export const HELPERS = {
  hashWords,
  hashBytes,
  hashIntArray,
  hashBoolArray,
  hashIntMatrix,
  setAt: <Item>(source: Item[], index: number, value: Item) => {
    if (index < 0 || index >= source.length) throw DEOPT;
    if (source[index] === value) return source;
    const copy = source.slice();
    copy[index] = value;
    return copy;
  },
  EMPTY: Object.freeze([]),
  subsets: (base: Plain[]) =>
    getSelections(base.length).map((selection) => getSubsetOf(base, selection)),
  subsetOf: getSubsetOf,
  subsetMask: getSubsetMask,
  nextSelection: getNextSelection,
  selectionCount: (base: unknown[]) => {
    if (base.length > MAXIMUM_SELECTION_BITS) throw DEOPT;
    return base.length;
  },
  bits: getBits,
  findSmallestImages: (sums: Int32Array, orbits: Orbits, tied: Int32Array) => {
    const order = orbits.order;
    const starts = orbits.starts;
    let isTied = true;
    for (let orbit = 0; orbit + 1 < starts.length; orbit++) {
      for (let index = starts[orbit]; index < starts[orbit + 1]; index++) {
        const atom = orbits.atoms[index];
        let position = index;
        for (; position > starts[orbit]; position--) {
          const previous = order[position - 1];
          if (sums[previous] < sums[atom] || (sums[previous] === sums[atom] && previous < atom)) {
            break;
          }
          order[position] = previous;
        }
        order[position] = atom;
        if (sums[atom] !== sums[orbits.atoms[starts[orbit]]]) isTied = false;
      }
    }
    if (isTied) {
      for (let image = 0; image + 1 < orbits.images.length; image++) tied[image] = image;
      orbits.first = 0;
      return orbits.images.length - 1;
    }
    let ties = 0;
    orbits.first = -1;
    do {
      const image = orbits.images[getArrangementRank(order, starts)];
      if (image === 0) orbits.first = 0;
      else tied[ties++] = image - 1;
    } while (permuteTies(sums, order, starts));
    if (orbits.first === -1) orbits.first = tied[0] + 1;
    return ties;
  },
  compareSignatures: (sums: Int32Array, left: Int32Array, right: Int32Array) => {
    for (let index = 0; index < left.length; index++) {
      const difference = sums[left[index]] - sums[right[index]];
      if (difference !== 0) return difference;
    }
    return 0;
  },
  compareBytes: (data: Uint8Array, start: number, end: number, other: Uint8Array, from: number) => {
    for (let index = start; index < end; index++) {
      const difference = data[index] - other[from + index - start];
      if (difference !== 0) return difference;
    }
    return 0;
  },
  compareAtomImage: (
    ranks: Int32Array,
    image: Int32Array,
    scratch: Int32Array,
    set: number[],
    other: number[],
  ) => {
    if (set.length !== other.length) return set.length - other.length;
    let moves = 0;
    for (let index = 0; index < set.length; index++) {
      const rank = ranks[image[set[index]]];
      let position = index;
      for (; position > 0 && rank < scratch[position - 1]; position--) {
        scratch[position] = scratch[position - 1];
      }
      scratch[position] = rank;
      moves += index - position;
      if (moves > set.length * MAXIMUM_MOVES_PER_ELEMENT) {
        for (let rest = index + 1; rest < set.length; rest++)
          scratch[rest] = ranks[image[set[rest]]];
        scratch.subarray(0, set.length).sort();
        break;
      }
    }
    for (let index = 0; index < set.length; index++) {
      const difference = scratch[index] - ranks[other[index]];
      if (difference !== 0) return difference;
    }
    return 0;
  },
  sortSeq: (sequence: Plain[], isBefore: (left: Plain, right: Plain) => boolean) => {
    const sorted = sequence.slice();
    for (let index = 1; index < sorted.length; index++) {
      const element = sorted[index];
      let position = index;
      for (; position > 0 && isBefore(element, sorted[position - 1]); position--) {
        sorted[position] = sorted[position - 1];
      }
      sorted[position] = element;
    }
    return sorted;
  },
  subsetMasks: (mask: number) => {
    const bits = getBits(mask);
    return getSelections(bits.length).map((selection) => getSubsetMask(bits, selection));
  },
  rankMask: (ranks: Int32Array, mask: number) => {
    let out = 0;
    for (let rest = mask; rest !== 0; rest &= rest - 1) {
      out |= 1 << ranks[31 - Math.clz32(rest & -rest)];
    }
    return out;
  },
  strBits: (ranks: Int32Array, order: Int32Array, mask: number) => {
    const ranked = HELPERS.rankMask(ranks, mask);
    const elements: number[] = [];
    for (let rest = ranked; rest !== 0; rest &= rest - 1) {
      elements.push(order[31 - Math.clz32(rest & -rest)]);
    }
    return elements;
  },
  compareStrMasks: (ranks: Int32Array, left: number, right: number) => {
    if (left === right) return 0;
    return HELPERS.compareMasks(HELPERS.rankMask(ranks, left), HELPERS.rankMask(ranks, right));
  },
  subsetStrMasks: (ranks: Int32Array, order: Int32Array, mask: number) => {
    const bits = HELPERS.strBits(ranks, order, mask);
    return getSelections(bits.length).map((selection) => getSubsetMask(bits, selection));
  },
  allInMask: (items: number[], mask: number) => {
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (item < 0 || item >= MASK_BITS || ((mask >>> item) & 1) === 0) return false;
    }
    return true;
  },
  allPackedInMask: (
    packed: number,
    length: number,
    bits: number,
    fieldMask: number,
    setMask: number,
  ) => {
    for (let index = 0, shift = 0; index < length; index++, shift += bits) {
      const item = (packed >>> shift) & fieldMask;
      if (item >= MASK_BITS || ((setMask >>> item) & 1) === 0) return false;
    }
    return true;
  },
  packGet: (packed: number, index: number, length: number, bits: number, mask: number) => {
    if (index < 0 || index >= length) return HELPERS.deopt();
    return (packed >>> (index * bits)) & mask;
  },
  packGetBool: (packed: number, index: number, length: number) => {
    if (index < 0 || index >= length) return HELPERS.deopt();
    return ((packed >>> index) & 1) !== 0;
  },
  packSet: (
    packed: number,
    index: number,
    value: number,
    length: number,
    bits: number,
    mask: number,
  ) => {
    if (index < 0 || index >= length) return HELPERS.deopt();
    if (value < 0 || value > mask) return HELPERS.fnWide();
    const shift = index * bits;
    return (packed & ~(mask << shift)) | (value << shift);
  },
  packSetBool: (packed: number, index: number, value: boolean, length: number) => {
    if (index < 0 || index >= length) return HELPERS.deopt();
    return value ? packed | (1 << index) : packed & ~(1 << index);
  },
  packPick: (
    elements: Plain[],
    positions: Int32Array,
    bits: number,
    mask: number,
    isBool: boolean,
  ) => {
    let packed = 0;
    if (isBool) {
      for (let index = 0; index < positions.length; index++) {
        if (elements[positions[index]]) packed |= 1 << index;
      }
      return packed;
    }
    for (let index = 0; index < positions.length; index++) {
      const value = Number(elements[positions[index]]);
      if (value < 0 || value > mask) return HELPERS.fnWide();
      packed |= value << (index * bits);
    }
    return packed;
  },
  fnWide: (): never => {
    throw FN_WIDE;
  },
  intervalEnd: (elements: Plain[]) => {
    if (elements.every((element, index) => element === index + 1)) return elements.length;
    throw SPARSE;
  },
  countFunctions: (elements: Plain[], low: number, high: number) =>
    elements.length ** Math.max(0, high - low + 1),
  odometer: (elements: Plain[], low: number, high: number) => {
    const length = Math.max(0, high - low + 1);
    if ((length > 0 && low !== 1) || length > MAXIMUM_ARRAY_LENGTH) throw DEOPT;
    if (elements.length ** length > Math.min(MAXIMUM_SEQUENCES, activeGetMaximumSetSize()))
      throw DEOPT;
    return length > 0 && elements.length === 0 ? undefined : new Int32Array(length);
  },
  pick: (elements: Plain[], positions: Int32Array) => {
    // eslint-disable-next-line unicorn/no-new-array
    const sequence = new Array<Plain>(positions.length);
    for (let index = 0; index < positions.length; index++) {
      sequence[index] = elements[positions[index]];
    }
    return sequence;
  },
  advance: (positions: Int32Array<ArrayBuffer>, base: number) =>
    advanceOdometer(positions, base) ? positions : undefined,
  sequences: (elements: Plain[], low: number, high: number) => {
    const sequences: Plain[][] = [];
    for (
      let positions = HELPERS.odometer(elements, low, high);
      positions !== undefined;
      positions = HELPERS.advance(positions, elements.length)
    ) {
      sequences.push(HELPERS.pick(elements, positions));
    }
    return sequences;
  },
  same: isSame,
  isKeyClash,
  sameMixedKeyed: (left: [number[], Plain[]], right: [number[], Plain[]]) =>
    isKeyClash(left[0], right[0]) ? HELPERS.deopt() : isSame(left, right),
  sameScalars: (left: Plain[], right: Plain[]) => {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  },
  deopt: (): never => {
    throw DEOPT;
  },
  tail: (target: Plain[]) => (target.length === 0 ? HELPERS.deopt() : target.slice(1)),
  subSeq: (target: Plain[], start: number, end: number) =>
    start === 1 && end === target.length
      ? target
      : target.slice(start - 1, start - 1 + getSubSeqLength(target, start, end)),
  sameSubSeqs: (
    left: Plain[],
    leftStart: number,
    leftEnd: number,
    right: Plain[],
    rightStart: number,
    rightEnd: number,
  ) => {
    const length = getSubSeqLength(left, leftStart, leftEnd);
    if (length !== getSubSeqLength(right, rightStart, rightEnd)) return false;
    for (let index = 0; index < length; index++) {
      if (!isSame(left[leftStart - 1 + index], right[rightStart - 1 + index])) return false;
    }
    return true;
  },
  append: (target: Plain[], element: Plain) => {
    const copy = target.slice();
    copy.push(element);
    return copy;
  },
  bit: (element: number) => {
    if (element >= 0 && element < MASK_BITS) return 1 << element;
    throw WIDE;
  },
  range: (low: number, high: number) => {
    if (low > high) return 0;
    if (low >= 0 && high < MASK_BITS) return ((2 ** (high - low + 1) - 1) << low) | 0;
    throw WIDE;
  },
  intervalSize: (low: number, high: number) => activeIntervalSize(low, high),
  getSequenceLength: (end: number) => {
    if (end > MAXIMUM_ARRAY_LENGTH) throw DEOPT;
    return Math.max(0, end);
  },
  isInInterval: (element: number, low: number, high: number) => element >= low && element <= high,
  isSubsetOfInterval: (elements: number[], low: number, high: number) =>
    elements.length === 0 || (elements[0] >= low && elements[elements.length - 1] <= high),
  interval: (low: number, high: number) => {
    if (high - low + 1 > activeGetMaximumSetSize()) throw DEOPT;
    return Array.from({ length: Math.max(0, high - low + 1) }, (_value, index) => low + index);
  },
  index: (index: Int32Array, offset: number) =>
    offset >= 0 && offset < index.length ? index[offset] : -1,
  has: (mask: number, element: number) =>
    element >= 0 && element < MASK_BITS && ((mask >>> element) & 1) !== 0,
  count: countBits,
  int: (value: number) => (value < ATOM_BASE ? value : HELPERS.deopt()),
  bool: (value: Plain) => (typeof value === "boolean" ? value : HELPERS.deopt()),
  compareMixed: (ranks: Int32Array, left: number, right: number) => {
    const isLeftAtom = left >= ATOM_BASE;
    const isRightAtom = right >= ATOM_BASE;
    if (isLeftAtom && isRightAtom) return ranks[left - ATOM_BASE] - ranks[right - ATOM_BASE];
    if (isLeftAtom || isRightAtom) return isLeftAtom ? -1 : 1;
    return left - right;
  },
  compareOption: (ranks: Int32Array, left: Plain, right: Plain) => {
    if (typeof left === "number" && typeof right === "number") return ranks[left] - ranks[right];
    if (typeof left === "number" || typeof right === "number") {
      return typeof left === "number" ? -1 : 1;
    }
    return Number(left) - Number(right);
  },
  compareMasks: (left: number, right: number) => {
    const sizes = countBits(left) - countBits(right);
    const difference = left ^ right;
    return sizes !== 0 || difference === 0
      ? sizes
      : (left & difference & -difference) !== 0
        ? -1
        : 1;
  },
  invertBits,
  shiftRight,
  add: (left: number, right: number) => checkInteger(left + right),
  subtract: (left: number, right: number) => checkInteger(left - right),
  multiply: (left: number, right: number) => checkInteger(left * right),
  power: (base: number, exponent: number) => {
    if (exponent < 0 || (base === 0 && exponent === 0)) throw DEOPT;
    return checkInteger(base ** exponent);
  },
  modulo: (left: number, right: number) => {
    if (right > 0) return ((left % right) + right) % right;
    throw DEOPT;
  },
  divide: (left: number, right: number) => {
    if (right !== 0) return checkInteger(Math.floor(left / right));
    throw DEOPT;
  },
  findMaskKey,
  toSequence: (map: Plain[][]) => {
    if (map[0].every((key, index) => key === index + 1)) return map[1];
    throw DEOPT;
  },
  toSequenceMask: (map: [number, Plain[]]) => {
    if (map[0] === HELPERS.range(1, map[1].length)) return map[1];
    throw DEOPT;
  },
  fromSequence: (values: Plain[]) => {
    if (values.length > activeGetMaximumSetSize()) throw DEOPT;
    return [values.map((_value, index) => index + 1), values];
  },
  fromSequenceMask: (values: Plain[]) => [HELPERS.range(1, values.length), values],
  functions: (elements: Plain[], low: number, high: number) => {
    const keys = HELPERS.interval(low, high);
    return HELPERS.sequences(elements, 1, keys.length).map((values) => [keys, values]);
  },
  functionsMask: (elements: Plain[], low: number, high: number) => {
    const keys = HELPERS.range(low, high);
    return HELPERS.sequences(elements, 1, high - low + 1).map((values) => [keys, values]);
  },
  functionsOn: (elements: Plain[], keys: number | Plain[]) =>
    HELPERS.sequences(elements, 1, typeof keys === "number" ? countBits(keys) : keys.length).map(
      (values) => [keys, values],
    ),
  lookupMask: (map: [number, Plain[]], key: number) => {
    const index = findMaskKey(map[0], key);
    if (index === -1) throw DEOPT;
    return map[1][index];
  },
  combineMasks: (left: [number, Plain[]], right: [number, Plain[]]) => {
    const keys = left[0] | right[0];
    const values: Plain[] = [];
    for (let rest = keys; rest !== 0; rest &= rest - 1) {
      const bit = rest & -rest;
      values.push(
        (left[0] & bit) !== 0
          ? left[1][countBits(left[0] & (bit - 1))]
          : right[1][countBits(right[0] & (bit - 1))],
      );
    }
    return [keys, values];
  },
  maximumSetSize: () => activeGetMaximumSetSize(),
  position: (lookup: Map<number, KeyPosition[]>, key: Plain) =>
    lookup.get(hashPlain(key))?.find((entry) => isSame(entry.key, key))?.position ?? -1,
  isIn: (buckets: Map<number, Plain[]>, plain: Plain) =>
    buckets.get(hashPlain(plain))?.some((item) => isSame(item, plain)) === true,
  addPage,
  varint: writeVarint,
};

export const runSource = <Result = CompiledSpec>(
  code: SpecCode,
  level: { value: number },
  recPools: RecPool[],
): Result =>
  new Function("K", "S", "B", "R", "RI", "RP", "D", "L", "A", "Q", "Z", "M", "H", "J", code.source)(
    code.inputs.constants,
    code.inputs.constantSets,
    code.inputs.bitmaps,
    code.inputs.ranks,
    code.inputs.rankOrder,
    recPools,
    code.inputs.indexes,
    code.inputs.lookups,
    code.inputs.atoms,
    code.inputs.preimages,
    new Int32Array(code.inputs.valueCount),
    getFullOrbits(code.inputs.preimages),
    HELPERS,
    level,
  );

export const runFingerprinter = (
  code: FingerprinterCode,
  fallbacks: ((plain: Plain) => void)[],
  words: Int32Array,
  recPools: RecPool[],
): ((state: Plain[]) => void) =>
  new Function(
    "H0",
    "H1",
    "H2",
    "H3",
    "L0",
    "L1",
    "L2",
    "L3",
    "A",
    "D",
    "X",
    "W",
    "H",
    "Z",
    "R",
    "RI",
    "RP",
    code.source,
  )(
    code.tables.H0,
    code.tables.H1,
    code.tables.H2,
    code.tables.H3,
    code.tables.L0,
    code.tables.L1,
    code.tables.L2,
    code.tables.L3,
    code.atoms,
    code.domains,
    fallbacks,
    words,
    HELPERS,
    code.zeroRuns,
    code.ranks,
    code.rankOrder,
    recPools,
  );

export const isInModel = (compiled: CompiledSpec, state: Plain[], parent?: Plain[]) => {
  const constraints = compiled.constraints;
  for (let index = 0; index < constraints.length; index++) {
    if (!constraints[index](state, parent)) return false;
  }
  if (parent === undefined) return true;
  const actionConstraints = compiled.actionConstraints;
  for (let index = 0; index < actionConstraints.length; index++) {
    if (!actionConstraints[index](parent, state)) return false;
  }
  return true;
};

export const holdsInvariants = (compiled: CompiledSpec, state: Plain[], parent?: Plain[]) => {
  const invariants = compiled.invariants;
  for (let index = 0; index < invariants.length; index++) {
    if (!invariants[index](state, parent)) return false;
  }
  return true;
};

export const hashState = (
  compiled: CompiledSpec,
  isEncoded: boolean,
  state: Plain[],
  arena: Arena,
  hash: Int32Array,
) => {
  if (isEncoded) {
    compiled.hash(state, arena, hash);
    return;
  }
  compiled.writeKey(state, arena);
  hashWords(arena.words, arena.start >> 2, arena.size >> 2, hash);
  arena.size = arena.start;
};

export const growHashSetTable = (table: HashSetTable) => {
  const old = table.slots;
  const slots = new Int32Array(old.length * 2);
  const mask = table.mask * 2 + 1;
  table.slots = slots;
  table.mask = mask;
  for (let position = 0; position < old.length; position += 2) {
    const low = old[position];
    const high = old[position + 1];
    if (low === 0 && high === 0) continue;
    let slot = low & mask;
    while (slots[slot << 1] !== 0 || slots[(slot << 1) + 1] !== 0) slot = (slot + 1) & mask;
    const base = slot << 1;
    slots[base] = low;
    slots[base + 1] = high;
  }
};

const growSharedWords = (words: { data: Int32Array<SharedArrayBuffer>; size: number }) => {
  const grown = new Int32Array(new SharedArrayBuffer(words.data.byteLength * 2));
  grown.set(words.data);
  words.data = grown;
};

const growSharedBytes = (bytes: { data: Uint8Array<SharedArrayBuffer>; size: number }) => {
  const grown = new Uint8Array(new SharedArrayBuffer(bytes.data.byteLength * 2));
  grown.set(bytes.data);
  bytes.data = grown;
};

export const createChunkExpander = (worker: TypedWorkerProgram) => {
  if (worker.maximumSetSize !== undefined) activeMaximumSetSize = worker.maximumSetSize;
  const level = { value: 1 };
  const recPools: RecPool[] = [];
  const compiled: CompiledSpec = runSource(worker.code, level, recPools);
  const words = new Int32Array(2);
  const fingerprint =
    worker.fingerprinter && runFingerprinter(worker.fingerprinter, [], words, recPools);
  const scratch = createArena();
  const hash = new Int32Array(2);
  const records = { data: new Int32Array(new SharedArrayBuffer(0)), size: 0 };
  const bytes = { data: new Uint8Array(new SharedArrayBuffer(0)), size: 0 };
  const sent: HashSetTable = {
    slots: new Int32Array(2 << 14),
    mask: (1 << 14) - 1,
    hasZero: false,
  };
  const hasModelConstraints =
    compiled.constraints.length > 0 || compiled.actionConstraints.length > 0;
  const hasActionProperties = compiled.actionProperties !== undefined;
  const invariantCount = compiled.invariants.length;
  const firstInvariant = invariantCount === 1 ? compiled.invariants[0] : undefined;
  const workerCtx: WorkerEmitContext = {
    sent,
    sentCount: 0,
    coordHashes: undefined,
    coordMask: 0,
    records,
    bytes,
    parent: [],
    successors: 0,
    isFailed: false,
    growSent: growHashSetTable,
    growRecords: growSharedWords,
    growBytes: growSharedBytes,
  };
  const createWorkerNext = compiled.createWorkerNext;
  const fastWorkerNext =
    worker.isEncoded &&
    !hasModelConstraints &&
    !hasActionProperties &&
    createWorkerNext !== undefined
      ? createWorkerNext(workerCtx)
      : undefined;
  const createWorkerEmit = compiled.createWorkerEmit;
  const fastWorkerEmit =
    fastWorkerNext === undefined &&
    worker.isEncoded &&
    !hasModelConstraints &&
    !hasActionProperties &&
    createWorkerEmit !== undefined
      ? createWorkerEmit(workerCtx)
      : undefined;
  let holdsActionProperties: ((next: Plain[]) => boolean) | undefined;
  const isSent = (low: number, high: number) => {
    if (low === 0 && high === 0) {
      if (sent.hasZero) return true;
      sent.hasZero = true;
      return false;
    }
    const coordHashes = workerCtx.coordHashes;
    if (coordHashes !== undefined && low !== 0 && high !== 0) {
      const coordMask2 = (workerCtx.coordMask << 1) | 1;
      for (let base = (low & workerCtx.coordMask) << 1; ; base = (base + 2) & coordMask2) {
        const storedLow = coordHashes[base];
        const storedHigh = coordHashes[base + 1];
        if (storedLow === low && storedHigh === high) return true;
        if (storedLow === 0 && storedHigh === 0) break;
      }
    }
    const slots = sent.slots;
    for (let slot = low & sent.mask; ; slot = (slot + 1) & sent.mask) {
      const base = slot << 1;
      const storedLow = slots[base];
      const storedHigh = slots[base + 1];
      if (storedLow === 0 && storedHigh === 0) {
        slots[base] = low;
        slots[base + 1] = high;
        if (++workerCtx.sentCount * 2 > sent.mask + 1) growHashSetTable(sent);
        return false;
      }
      if (storedLow === low && storedHigh === high) return true;
    }
  };
  const emit = (successor: Plain[], isUnchanged: boolean) => {
    if (workerCtx.isFailed) return;
    workerCtx.successors++;
    if (
      hasActionProperties &&
      holdsActionProperties !== undefined &&
      !holdsActionProperties(successor)
    ) {
      workerCtx.isFailed = true;
      return;
    }
    if (hasModelConstraints) {
      const isOutOfModel = !isInModel(compiled, successor, workerCtx.parent);
      if (isOutOfModel || isUnchanged) {
        if (isOutOfModel && !holdsInvariants(compiled, successor, workerCtx.parent)) {
          workerCtx.isFailed = true;
        }
        return;
      }
    } else if (isUnchanged) {
      return;
    }
    hashState(compiled, worker.isEncoded, successor, scratch, hash);
    if (isSent(hash[0], hash[1])) return;
    const isOk =
      invariantCount === 0
        ? true
        : firstInvariant !== undefined
          ? firstInvariant(successor, workerCtx.parent)
          : holdsInvariants(compiled, successor, workerCtx.parent);
    if (!isOk) {
      workerCtx.isFailed = true;
      return;
    }
    compiled.encode(successor, scratch);
    const length = scratch.size - scratch.start;
    while (bytes.size + length > bytes.data.length) growSharedBytes(bytes);
    const data = bytes.data;
    const encoded = scratch.data;
    const baseOffset = bytes.size;
    const startOffset = scratch.start;
    for (let offset = 0; offset < length; offset++) {
      data[baseOffset + offset] = encoded[startOffset + offset];
    }
    bytes.size = baseOffset + length;
    scratch.size = startOffset;
    if (records.size + 3 > records.data.length) growSharedWords(records);
    const rec = records.data;
    const r = records.size;
    rec[r] = length;
    rec[r + 1] = hash[0];
    rec[r + 2] = hash[1];
    records.size = r + 3;
  };
  const stepEmit = fastWorkerEmit ?? emit;
  const expand = (chunk: TypedChunk): TypedChunkResult => {
    records.data = chunk.recycledRecords ?? new Int32Array(new SharedArrayBuffer(1 << 17));
    records.size = 0;
    bytes.data = chunk.recycledBytes ?? new Uint8Array(new SharedArrayBuffer(1 << 19));
    bytes.size = 0;
    workerCtx.coordHashes = chunk.coordHashes;
    workerCtx.coordMask = chunk.coordMask ?? 0;
    workerCtx.isFailed = false;
    const cursor = { data: chunk.bytes, position: 0 };
    try {
      for (let offset = 0; offset < chunk.count && !workerCtx.isFailed; offset++) {
        const state = compiled.decode(cursor);
        if (fingerprint) fingerprint(worker.isImaged ? compiled.represent(state) : state);
        level.value = chunk.depth + 1;
        workerCtx.parent = state;
        holdsActionProperties = hasActionProperties
          ? compiled.actionProperties?.(state)
          : undefined;
        compiled.composed[0] = 0;
        workerCtx.successors = 0;
        if (records.size + 4 > records.data.length) growSharedWords(records);
        const head = records.size;
        records.data[head] = words[0];
        records.data[head + 1] = words[1];
        records.size = head + 4;
        if (fastWorkerNext !== undefined) fastWorkerNext(state);
        else compiled.next(state, stepEmit);
        if (workerCtx.successors === 0 && worker.isDeadlockChecked) workerCtx.isFailed = true;
        records.data[head + 2] = compiled.composed[0] + workerCtx.successors;
        records.data[head + 3] = (records.size - head - 4) / 3;
      }
    } catch {
      workerCtx.isFailed = true;
    }
    return {
      first: chunk.first,
      isFailed: workerCtx.isFailed,
      records: records.data,
      bytes: bytes.data,
      inputBytes: chunk.bytes,
    };
  };
  return {
    expand,
    loadRecords: (pools: RecPoolData[]) => {
      for (const data of pools) recPools.push(new RecPool(data.maxLen, undefined, data));
    },
  };
};
