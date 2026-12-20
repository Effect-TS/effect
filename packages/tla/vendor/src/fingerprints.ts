import {
  combineHash,
  getFingerprintError,
  getValueFingerprint,
  getValueHash,
  isSameValue,
  isUnfingerprintableHash,
  type Value,
} from "./values";

const EMPTY = 0;
const INITIAL_CAPACITY = 1 << 12;

interface FingerprintTable {
  insert: (first: number, second: number) => boolean;
}

const mixHash = (hash: number) => {
  const first = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  const second = Math.imul(first ^ (first >>> 15), 0x846ca68b);
  return second ^ (second >>> 16);
};

export const writeStateFingerprint = (state: Value[], fingerprint: Int32Array) => {
  let first = 0x811c9dc5;
  let second = 0x6a09e667;
  for (let index = 0; index < state.length; index++) {
    first = Math.imul(first ^ getValueHash(state[index]), 0x01000193);
    second = Math.imul(second ^ getValueFingerprint(state[index]), 0x5bd1e995);
  }
  const mixed = mixHash(first);
  fingerprint[0] = mixed === 0 || mixed === 1 ? 2 : mixed;
  fingerprint[1] = mixHash(second);
};

export const createFingerprintTable = (): FingerprintTable => {
  let tableSlots = new Int32Array(INITIAL_CAPACITY * 2);
  let used = 0;
  const findSlot = (slots: Int32Array, first: number, second: number) => {
    const mask = slots.length / 2 - 1;
    for (let index = first & mask; ; index = (index + 1) & mask) {
      const stored = slots[index * 2];
      if (stored === EMPTY) return index;
      if (stored === first && slots[index * 2 + 1] === second) return index;
    }
  };
  const grow = () => {
    const previous = tableSlots;
    const slots = new Int32Array(previous.length * 2);
    for (let index = 0; index < previous.length; index += 2) {
      if (previous[index] === EMPTY) continue;
      const slot = findSlot(slots, previous[index], previous[index + 1]);
      slots[slot * 2] = previous[index];
      slots[slot * 2 + 1] = previous[index + 1];
    }
    tableSlots = slots;
  };
  return {
    insert: (first, second) => {
      if (used * 4 >= tableSlots.length) grow();
      const slot = findSlot(tableSlots, first, second);
      if (tableSlots[slot * 2] === first) return false;
      tableSlots[slot * 2] = first;
      tableSlots[slot * 2 + 1] = second;
      used++;
      return true;
    },
  };
};

export interface StateTable {
  slots: Int32Array;
  size: number;
  shift: number;
  states: Value[][];
}

// A V8 Map holds at most 2^24 entries.
export const createStateTable = (states: Value[][]): StateTable => ({
  slots: new Int32Array(1 << 17),
  size: 0,
  shift: 16,
  states,
});

export const getStateHash = (state: Value[]) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < state.length; index++)
    hash = combineHash(hash, getValueHash(state[index]));
  return hash & 0x3fffffff;
};

export const getModelStateHash = (state: Value[]) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < state.length; index++) {
    const valueHash = getValueHash(state[index]);
    if (isUnfingerprintableHash(valueHash)) return -1;
    hash = combineHash(hash, valueHash);
  }
  return hash & 0x3fffffff;
};

export const fingerprintModelState = (state: Value[]) => {
  for (const value of state) {
    const error = getFingerprintError(value);
    if (error) throw error;
  }
};

export const isSameState = (stored: Value[], state: Value[]) => {
  for (let position = 0; position < state.length; position++) {
    if (!isSameValue(stored[position], state[position])) return false;
  }
  return true;
};

const getSlot = (table: StateTable, hash: number) =>
  (Math.imul(hash, 0x9e3779b1) >>> table.shift) << 1;

export const findStateIndex = (table: StateTable, hash: number, state: Value[]) => {
  const mask = table.slots.length - 1;
  for (let slot = getSlot(table, hash); ; slot = (slot + 2) & mask) {
    const entry = table.slots[slot + 1];
    if (entry === 0) return -1;
    if (table.slots[slot] === hash && isSameState(table.states[entry - 1], state)) {
      return entry - 1;
    }
  }
};

export const findFingerprintIndex = (
  table: StateTable,
  hash: number,
  fingerprints: Int32Array,
  first: number,
  second: number,
) => {
  const mask = table.slots.length - 1;
  for (let slot = getSlot(table, hash); ; slot = (slot + 2) & mask) {
    const entry = table.slots[slot + 1];
    if (entry === 0) return -1;
    if (
      table.slots[slot] === hash &&
      fingerprints[2 * entry - 2] === first &&
      fingerprints[2 * entry - 1] === second
    ) {
      return entry - 1;
    }
  }
};

export const findLazyFingerprintIndex = (
  table: StateTable,
  hash: number,
  state: Value[],
  ensureFingerprint: (position: number) => Int32Array,
  scratch: Int32Array,
) => {
  const mask = table.slots.length - 1;
  let hasCandidate = false;
  for (let slot = getSlot(table, hash); ; slot = (slot + 2) & mask) {
    const entry = table.slots[slot + 1];
    if (entry === 0) return -1;
    if (table.slots[slot] === hash) {
      if (!hasCandidate) {
        writeStateFingerprint(state, scratch);
        hasCandidate = true;
      }
      const pos = entry - 1;
      const fps = ensureFingerprint(pos);
      if (fps[2 * pos] === scratch[0] && fps[2 * pos + 1] === scratch[1]) {
        return pos;
      }
    }
  }
};

const insertSeenState = (table: StateTable, hash: number, entry: number) => {
  const mask = table.slots.length - 1;
  let slot = getSlot(table, hash);
  while (table.slots[slot + 1] !== 0) slot = (slot + 2) & mask;
  table.slots[slot] = hash;
  table.slots[slot + 1] = entry;
};

export const markSeenState = (table: StateTable, hash: number, index: number) => {
  table.size++;
  if (table.size * 4 > table.slots.length) {
    const slots = table.slots;
    table.slots = new Int32Array(slots.length * 2);
    table.shift--;
    for (let slot = 0; slot < slots.length; slot += 2) {
      if (slots[slot + 1] !== 0) insertSeenState(table, slots[slot], slots[slot + 1]);
    }
  }
  insertSeenState(table, hash, index + 1);
};

export interface SeenFingerprints {
  slots: Int32Array<SharedArrayBuffer>;
  size: number;
}

const SEEN_WORDS = 3;

const createSeenSlots = (capacity: number) =>
  new Int32Array(new SharedArrayBuffer(capacity * SEEN_WORDS * 4));

export const createSeenFingerprints = (): SeenFingerprints => ({
  slots: createSeenSlots(INITIAL_CAPACITY),
  size: 0,
});

const findSeenSlot = (slots: Int32Array, hash: number, first: number, second: number) => {
  const mask = slots.length / SEEN_WORDS - 1;
  for (let slot = first & mask; ; slot = (slot + 1) & mask) {
    const stored = Atomics.load(slots, slot * SEEN_WORDS);
    if (stored === EMPTY) return -1 - slot;
    if (
      stored === first &&
      slots[slot * SEEN_WORDS + 1] === second &&
      slots[slot * SEEN_WORDS + 2] === hash
    ) {
      return slot;
    }
  }
};

const writeSeenSlot = (slots: Int32Array, hash: number, first: number, second: number) => {
  const found = findSeenSlot(slots, hash, first, second);
  if (found >= 0) return false;
  const index = (-1 - found) * SEEN_WORDS;
  slots[index + 1] = second;
  slots[index + 2] = hash;
  Atomics.store(slots, index, first);
  return true;
};

export const addSeenFingerprint = (
  seen: SeenFingerprints,
  hash: number,
  first: number,
  second: number,
) => {
  if (seen.size * 2 >= seen.slots.length / SEEN_WORDS) {
    const previous = seen.slots;
    seen.slots = createSeenSlots((2 * previous.length) / SEEN_WORDS);
    for (let index = 0; index < previous.length; index += SEEN_WORDS) {
      if (previous[index] !== EMPTY) {
        writeSeenSlot(seen.slots, previous[index + 2], previous[index], previous[index + 1]);
      }
    }
  }
  if (writeSeenSlot(seen.slots, hash, first, second)) seen.size++;
};

export const hasSeenFingerprint = (
  slots: Int32Array,
  hash: number,
  first: number,
  second: number,
) => findSeenSlot(slots, hash, first, second) >= 0;

interface SharedFingerprints {
  slots: BigInt64Array<SharedArrayBuffer>;
  words?: Int32Array<SharedArrayBuffer>;
  used: Int32Array<SharedArrayBuffer>;
}

export interface SharedUsedBatch {
  count: number;
}

// Node posts a typed array over a SharedArrayBuffer of 4 GiB or more with length 0, so messages carry the buffers.
export interface SharedFingerprintBuffers {
  slots: SharedArrayBuffer;
  used: SharedArrayBuffer;
}

const INITIAL_SHARED_CAPACITY = 1 << 16;
const SHARED_WRITING = 1;
const SHARED_USED_BATCH = 64;

const getSharedWords = (table: SharedFingerprints) => {
  if (table.words === undefined) table.words = new Int32Array(table.slots.buffer);
  return table.words;
};

const insertSharedKey = (slots: Int32Array<SharedArrayBuffer>, first: number, second: number) => {
  const mask = (slots.length >>> 1) - 1;
  for (let index = first & mask; ; index = (index + 1) & mask) {
    const base = index << 1;
    let stored = Atomics.load(slots, base);
    while (stored === SHARED_WRITING) stored = Atomics.load(slots, base);
    if (stored === first && slots[base + 1] === second) return false;
    if (stored !== EMPTY) continue;
    const previous = Atomics.compareExchange(slots, base, EMPTY, SHARED_WRITING);
    if (previous === EMPTY) {
      slots[base + 1] = second;
      Atomics.store(slots, base, first);
      return true;
    }
    let settled = previous;
    while (settled === SHARED_WRITING) settled = Atomics.load(slots, base);
    if (settled === first && slots[base + 1] === second) return false;
  }
};

export const createSharedFingerprints = (): SharedFingerprints => {
  const buffer = new SharedArrayBuffer(INITIAL_SHARED_CAPACITY * 8);
  return {
    slots: new BigInt64Array(buffer),
    words: new Int32Array(buffer),
    used: new Int32Array(new SharedArrayBuffer(4)),
  };
};

export const insertSharedFingerprint = (
  table: SharedFingerprints,
  first: number,
  second: number,
  batch?: SharedUsedBatch,
) => {
  const keyFirst = first === EMPTY || first === SHARED_WRITING ? 2 : first;
  if (!insertSharedKey(getSharedWords(table), keyFirst, second)) return false;
  if (batch === undefined) {
    Atomics.add(table.used, 0, 1);
  } else if (++batch.count >= SHARED_USED_BATCH) {
    Atomics.add(table.used, 0, batch.count);
    batch.count = 0;
  }
  return true;
};

export const flushSharedFingerprints = (table: SharedFingerprints, batch: SharedUsedBatch) => {
  if (batch.count === 0) return;
  Atomics.add(table.used, 0, batch.count);
  batch.count = 0;
};

export const isSharedFingerprintsFull = (table: SharedFingerprints, pending = 0) =>
  (Atomics.load(table.used, 0) + pending) * 2 >= table.slots.length;

export const getSharedFingerprintBuffers = (
  table: SharedFingerprints,
): SharedFingerprintBuffers => ({
  slots: table.slots.buffer,
  used: table.used.buffer,
});

export const createSharedFingerprintsFromBuffers = (
  buffers: SharedFingerprintBuffers,
): SharedFingerprints => ({
  slots: new BigInt64Array(buffers.slots),
  words: new Int32Array(buffers.slots),
  used: new Int32Array(buffers.used),
});

export const growSharedFingerprints = (table: SharedFingerprints): SharedFingerprints => {
  const old = getSharedWords(table);
  const buffer = new SharedArrayBuffer(old.byteLength * 2);
  const words = new Int32Array(buffer);
  const mask = (words.length >>> 1) - 1;
  for (let offset = 0; offset < old.length; offset += 2) {
    const first = old[offset];
    if (first === EMPTY) continue;
    let index = first & mask;
    while (words[index << 1] !== EMPTY) index = (index + 1) & mask;
    const base = index << 1;
    words[base] = first;
    words[base + 1] = old[offset + 1];
  }
  return { slots: new BigInt64Array(buffer), words, used: table.used };
};
