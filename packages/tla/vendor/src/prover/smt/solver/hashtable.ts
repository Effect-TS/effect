import { SmtInvariantError } from "../../../errors";

const INITIAL_CAPACITY = 8;
const SMALL_TABLE_CAPACITY = 64;
const FREE = 0;
const DELETED = 1;
const USED = 2;

export const getIdentityHash = (key: number) => key;

export class ObjMap<V> {
  private capacity: number;
  private states: Uint8Array;
  private slotKeys: Int32Array;
  private slotValues: (V | undefined)[];
  private numDeleted = 0;
  size = 0;

  constructor(
    private getHash: (key: number) => number,
    initialCapacity = INITIAL_CAPACITY,
  ) {
    this.capacity = initialCapacity;
    this.states = new Uint8Array(initialCapacity);
    this.slotKeys = new Int32Array(initialCapacity);
    const values: (V | undefined)[] = [];
    for (let i = 0; i < initialCapacity; i++) values.push(undefined);
    this.slotValues = values;
  }

  private findSlot(key: number) {
    const capacity = this.capacity;
    const mask = capacity - 1;
    const states = this.states;
    const slotKeys = this.slotKeys;
    const begin = this.getHash(key) & mask;
    for (let offset = 0; offset < capacity; offset++) {
      const slot = (begin + offset) & mask;
      const state = states[slot];
      if (state === FREE) return -1;
      if (state === USED && slotKeys[slot] === key) return slot;
    }
    return -1;
  }

  private moveTable(capacity: number) {
    const oldStates = this.states;
    const oldKeys = this.slotKeys;
    const oldValues = this.slotValues;
    this.capacity = capacity;
    const states = new Uint8Array(capacity);
    const slotKeys = new Int32Array(capacity);
    const slotValues: (V | undefined)[] = [];
    for (let i = 0; i < capacity; i++) slotValues.push(undefined);
    this.states = states;
    this.slotKeys = slotKeys;
    this.slotValues = slotValues;
    this.numDeleted = 0;
    const mask = capacity - 1;
    for (let slot = 0; slot < oldStates.length; slot++) {
      if (oldStates[slot] !== USED) continue;
      let target = this.getHash(oldKeys[slot]) & mask;
      while (states[target] !== FREE) target = (target + 1) & mask;
      states[target] = USED;
      slotKeys[target] = oldKeys[slot];
      slotValues[target] = oldValues[slot];
    }
  }

  has(key: number) {
    return this.findSlot(key) !== -1;
  }

  get(key: number) {
    const slot = this.findSlot(key);
    return slot === -1 ? undefined : this.slotValues[slot];
  }

  replace(key: number, value: V) {
    const slot = this.findSlot(key);
    if (slot !== -1) this.slotValues[slot] = value;
  }

  set(key: number, value: V) {
    if ((this.size + this.numDeleted) << 2 > this.capacity * 3) this.moveTable(this.capacity << 1);
    const mask = this.capacity - 1;
    const begin = this.getHash(key) & mask;
    let deletedSlot = -1;
    for (let offset = 0; offset < this.capacity; offset++) {
      const slot = (begin + offset) & mask;
      if (this.states[slot] === USED) {
        if (this.slotKeys[slot] === key) {
          this.slotValues[slot] = value;
          return;
        }
      } else if (this.states[slot] === FREE) {
        const target = deletedSlot === -1 ? slot : deletedSlot;
        if (deletedSlot !== -1) this.numDeleted--;
        this.states[target] = USED;
        this.slotKeys[target] = key;
        this.slotValues[target] = value;
        this.size++;
        return;
      } else deletedSlot = slot;
    }
    throw new SmtInvariantError("the hash table is full");
  }

  delete(key: number) {
    const slot = this.findSlot(key);
    if (slot === -1) return;
    this.size--;
    if (this.states[(slot + 1) & (this.capacity - 1)] === FREE) {
      this.states[slot] = FREE;
      return;
    }
    this.states[slot] = DELETED;
    this.numDeleted++;
    if (this.numDeleted > this.size && this.numDeleted > SMALL_TABLE_CAPACITY)
      this.moveTable(this.capacity);
  }

  clear() {
    if (this.size === 0 && this.numDeleted === 0) return;
    let overhead = 0;
    const states = this.states;
    const capacity = this.capacity;
    for (let slot = 0; slot < capacity; slot++) if (states[slot] === FREE) overhead++;
    if (capacity > 16 && overhead << 2 > capacity * 3) {
      const nextCapacity = capacity >> 1;
      this.capacity = nextCapacity;
      this.states = new Uint8Array(nextCapacity);
      this.slotKeys = new Int32Array(nextCapacity);
      const values: (V | undefined)[] = [];
      for (let i = 0; i < nextCapacity; i++) values.push(undefined);
      this.slotValues = values;
    } else {
      states.fill(0);
      this.slotValues.fill(undefined);
    }
    this.size = 0;
    this.numDeleted = 0;
  }

  *entries(): IterableIterator<[number, V]> {
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this.states[slot] === USED) {
        const value = this.slotValues[slot];
        if (value !== undefined) yield [this.slotKeys[slot], value];
      }
    }
  }

  *values(): IterableIterator<V> {
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this.states[slot] === USED) {
        const value = this.slotValues[slot];
        if (value !== undefined) yield value;
      }
    }
  }

  *keys(): IterableIterator<number> {
    for (let slot = 0; slot < this.capacity; slot++)
      if (this.states[slot] === USED) yield this.slotKeys[slot];
  }

  [Symbol.iterator]() {
    return this.entries();
  }
}

export class KeyedHashtable<T> {
  private firsts: T[] = [];
  private indices = new Map<string, number>();
  private table: ObjMap<T>;

  constructor(
    getHash: (item: T) => number,
    private getKey: (item: T) => string,
  ) {
    this.table = new ObjMap((index) => getHash(this.firsts[index]));
  }

  has(item: T) {
    return this.indices.has(this.getKey(item));
  }

  insert(item: T) {
    const key = this.getKey(item);
    const index = this.indices.get(key) ?? this.firsts.push(item) - 1;
    this.indices.set(key, index);
    this.table.set(index, item);
  }

  values() {
    return this.table.values();
  }
}

export class ObjHashtable {
  private map: ObjMap<true>;

  constructor(getHash: (key: number) => number, initialCapacity = INITIAL_CAPACITY) {
    this.map = new ObjMap(getHash, initialCapacity);
  }

  get size() {
    return this.map.size;
  }

  has(key: number) {
    return this.map.has(key);
  }

  add(key: number) {
    this.map.set(key, true);
  }

  delete(key: number) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }

  [Symbol.iterator]() {
    return this.map.keys();
  }
}
