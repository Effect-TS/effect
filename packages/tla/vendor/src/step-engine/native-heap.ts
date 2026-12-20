import { TlaHeapBudgetError, TlaStepEngineDifferenceError, TlaStepEngineFallback } from "../errors";
import {
  combineFunctions,
  createFunction,
  createTuple,
  finishLazyRange,
  getFieldSlots,
  getPageRecord,
  getShape,
  isCanonicalPage,
  LazyRangeFunction,
  REJECTION_BITS,
  setRecordFields,
  stringToUnits,
  truncatePage,
  updateFunction,
  VALUE_LAZY_RANGE,
  valuesEqual,
  writePageRecords,
  type FunctionValue,
  type SharedParts,
  type Value,
} from "../values";
import { registers, type Constants } from "./engine";
import {
  createField,
  createShape,
  FIELDS,
  findUnitsPosition,
  getBuiltNames,
  getField,
  getFieldOf,
  getFunction,
  getList,
  getNumber,
  getString,
  isFunctionValue,
  lookup,
  type EnvironmentLayout,
  type Field,
  type Shape,
} from "./heap";
import {
  descriptorFromTla,
  fromTla,
  getBucket,
  hasNoLimbs,
  isEmptyModel,
  keyFromTla,
  keyToTla,
  NCompletion,
  NObj,
  NSym,
  toTla,
  type NativeValue,
  type NDesc,
  type NKey,
} from "./native-values";
import { NCollection } from "./collections";
import { STEP_ENGINE_MODE } from "./mode";
import { NBuffer } from "./typed-arrays";

const PAGE_BITS = 8;
const PAGE_SIZE = 1 << PAGE_BITS;
const NAMED = -1;

export class NBinding {
  readonly value: NativeValue;
  readonly mutable: boolean;
  readonly init: boolean;
  readonly strict: boolean;
  readonly deletable: boolean;
  tla: Value | undefined = undefined;

  constructor(
    value: NativeValue,
    isMutable: boolean,
    isInitialized: boolean,
    isStrict: boolean,
    isDeletable: boolean,
  ) {
    this.value = value;
    this.mutable = isMutable;
    this.init = isInitialized;
    this.strict = isStrict;
    this.deletable = isDeletable;
  }
}

export class NFrame {
  readonly func: NObj;
  readonly args: NativeValue;
  readonly this: NativeValue;
  readonly site: Value;
  readonly next: NFrame | Value;
  readonly isNew: boolean;
  tla: Value | undefined = undefined;

  constructor(
    func: NObj,
    args: NativeValue,
    thisValue: NativeValue,
    site: Value,
    next: NFrame | Value,
    isNew = false,
  ) {
    this.func = func;
    this.args = args;
    this.this = thisValue;
    this.site = site;
    this.next = next;
    this.isNew = isNew;
  }
}

export const getFrameTla = (frame: NFrame | Value): Value => {
  if (typeof frame !== "object" || frame === null || !(frame instanceof NFrame)) return frame;
  frame.tla ??= registers.constants.makeFrame([
    toTla(frame.func),
    toTla(frame.args),
    toTla(frame.this),
    frame.isNew,
    frame.site,
    getFrameTla(frame.next),
  ]);
  return frame.tla;
};

const bindingFromTla = (record: Value) => {
  const constants = registers.constants;
  let binding: NBinding;
  if (
    typeof record === "object" &&
    record.kind === "Function" &&
    record.shape === constants.makeBinding.shape
  ) {
    const range = record.range;
    binding = new NBinding(
      fromTla(range[constants.bindingSlotValue]),
      range[constants.bindingSlotMutable] === true,
      range[constants.bindingSlotInit] === true,
      range[constants.bindingSlotStrict] === true,
      range[constants.bindingSlotDeletable] === true,
    );
  } else {
    binding = new NBinding(
      fromTla(getFieldOf(record, FIELDS.value)),
      getField(record, FIELDS.mutable) === true,
      getField(record, FIELDS.init) === true,
      getField(record, FIELDS.strict) === true,
      getField(record, FIELDS.deletable) === true,
    );
  }
  binding.tla = record;
  return binding;
};

const bindingToTla = (binding: NBinding) => {
  binding.tla ??= registers.constants.makeBinding([
    toTla(binding.value),
    binding.mutable,
    binding.init,
    binding.strict,
    binding.deletable,
  ]);
  return binding.tla;
};

class NRandomKey {
  readonly value: Value;

  constructor(value: Value) {
    this.value = value;
  }
}

type HeapKey = NKey | NRandomKey;

const compareIndexKeys = (left: string, right: string) => Number(left) - Number(right);

const isNativeKey = (key: HeapKey): key is NKey =>
  typeof key === "string" || !(key instanceof NRandomKey);

const getKeyTla = (key: HeapKey) =>
  typeof key === "string" ? keyToTla(key) : key instanceof NRandomKey ? key.value : key.tla;

export const isRandomStringKey = (value: NativeValue): value is Value => {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    value.kind !== "Function" ||
    getField(value, FIELDS.type) !== "string" ||
    getField(value, FIELDS.host) !== "random"
  ) {
    return false;
  }
  const partsField = getField(value, FIELDS.parts);
  if (partsField === undefined) return false;
  const parts = getList(partsField);
  for (let index = 0; index < parts.length; index++) {
    const units = getField(parts[index], FIELDS.units);
    if (units === undefined) continue;
    const list = getList(units);
    for (let position = 0; position < list.length; position++) {
      const code = getNumber(list[position]);
      if (code < 48 || code > 57) return true;
    }
  }
  return false;
};

const isUnitsDifferingLists = (
  left: Value[] | string,
  right: Value[] | string,
  isWholeLeft: boolean,
  isWholeRight: boolean,
  isFromEnd: boolean,
) => {
  const leftLength = left.length;
  const rightLength = right.length;
  const shared = Math.min(leftLength, rightLength);
  for (let index = 0; index < shared; index++) {
    const leftUnit =
      typeof left === "string"
        ? left.charCodeAt(isFromEnd ? leftLength - 1 - index : index)
        : getNumber(left[isFromEnd ? leftLength - 1 - index : index]);
    const rightUnit =
      typeof right === "string"
        ? right.charCodeAt(isFromEnd ? rightLength - 1 - index : index)
        : getNumber(right[isFromEnd ? rightLength - 1 - index : index]);
    if (leftUnit !== rightUnit) return true;
  }
  return (isWholeLeft && leftLength < rightLength) || (isWholeRight && rightLength < leftLength);
};

const isRandomDistinct = (left: Value, right: Value | string): boolean => {
  const leftParts = getList(getFieldOf(left, FIELDS.parts));
  const leftLead = getPartUnits(leftParts[0]);
  const leftTrail = getPartUnits(leftParts[leftParts.length - 1]);
  if (typeof right === "string") {
    return (
      isUnitsDifferingLists(leftLead, right, false, true, false) ||
      isUnitsDifferingLists(leftTrail, right, false, true, true)
    );
  }
  const rightParts = getList(getFieldOf(right, FIELDS.parts));
  const rightLead = getPartUnits(rightParts[0]);
  const rightTrail = getPartUnits(rightParts[rightParts.length - 1]);
  return (
    isUnitsDifferingLists(leftLead, rightLead, false, false, false) ||
    isUnitsDifferingLists(leftTrail, rightTrail, false, false, true)
  );
};

const isSameKeys = (keys: HeapKey[], source: Value[]) =>
  keys.length === source.length &&
  keys.every((key, index) => {
    const other = fromTla(source[index]);
    return key instanceof NRandomKey
      ? typeof other === "object" &&
          other !== null &&
          "kind" in other &&
          valuesEqual(key.value, other)
      : key === other;
  });

const isUnitsDiffering = (units: Value[], key: string, isFromEnd: boolean) => {
  const shared = Math.min(units.length, key.length);
  for (let index = 0; index < shared; index++) {
    const unit = getNumber(units[isFromEnd ? units.length - 1 - index : index]);
    if (unit !== key.charCodeAt(isFromEnd ? key.length - 1 - index : index)) return true;
  }
  return key.length < units.length;
};

const getPartUnits = (part: Value) => {
  const units = getField(part, FIELDS.units);
  return units === undefined ? [] : getList(units);
};

const isDistinctFromRandom = (random: Value, key: string) => {
  const parts = getList(getFieldOf(random, FIELDS.parts));
  return (
    isUnitsDiffering(getPartUnits(parts[0]), key, false) ||
    isUnitsDiffering(getPartUnits(parts[parts.length - 1]), key, true)
  );
};

const getPageLength = (page: Value) =>
  isCanonicalPage(page) ? page.records.length : getList(page).length;

const getNextPage = (index: number, tail: number, ids: number[], cursor: number) =>
  index + 1 >= tail
    ? index + 1
    : cursor < ids.length
      ? Math.min(tail, (ids[cursor] - 1) >> PAGE_BITS)
      : tail;

const getRecordAt = (page: Value, slot: number) =>
  isCanonicalPage(page) ? getPageRecord(page, slot) : getList(page)[slot];

const isRejection = (slots: Value | undefined) =>
  getFieldOf(slots, FIELDS.state) === "rejected" && getFieldOf(slots, FIELDS.isHandled) !== true;

const isRejectedPromise = (record: Value) =>
  getObjectClass(record) === "promise" && isRejection(getObjectSlots(record));

type NamedBucket = Map<HeapKey, NDesc>;
type Buckets = Map<number, NamedBucket>;

const ENV_BUCKET_COUNT = 16;
const ENV_BUCKET_MASK = 15;
const ENV_BUCKET_THRESHOLD = 64;

type BindingBuckets = (Map<string, NBinding> | undefined)[];
type BindingStore = Map<string, NBinding> | BindingBuckets;

const hashBindingBucket = (name: string) => {
  const length = name.length;
  if (length === 0) return 0;
  return (
    (name.charCodeAt(0) * 31 +
      name.charCodeAt(length - 1) * 17 +
      name.charCodeAt(length >> 1) * 7 +
      length) &
    ENV_BUCKET_MASK
  );
};

const getBindingFromStore = (
  store: BindingStore | undefined,
  name: string,
): NBinding | undefined => {
  if (store === undefined) return undefined;
  if (Array.isArray(store)) return store[hashBindingBucket(name)]?.get(name);
  return store.get(name);
};

const isBindingStoreEmpty = (store: BindingStore): boolean => {
  if (!Array.isArray(store)) return store.size === 0;
  for (let slot = 0; slot < ENV_BUCKET_COUNT; slot++) {
    const bucket = store[slot];
    if (bucket !== undefined && bucket.size > 0) return false;
  }
  return true;
};

const forEachBinding = (store: BindingStore, visit: (binding: NBinding, name: string) => void) => {
  if (!Array.isArray(store)) {
    for (const [name, binding] of store) visit(binding, name);
    return;
  }
  for (let slot = 0; slot < ENV_BUCKET_COUNT; slot++) {
    const bucket = store[slot];
    if (bucket !== undefined) {
      for (const [name, binding] of bucket) visit(binding, name);
    }
  }
};

const promoteBindings = (map: Map<string, NBinding>): BindingBuckets => {
  // eslint-disable-next-line unicorn/no-new-array
  const buckets: BindingBuckets = new Array(ENV_BUCKET_COUNT);
  for (const [name, binding] of map) {
    const slot = hashBindingBucket(name);
    let bucket = buckets[slot];
    if (bucket === undefined) {
      bucket = new Map();
      buckets[slot] = bucket;
    }
    bucket.set(name, binding);
  }
  return buckets;
};

type ObjectSlots = Value | NBuffer | NCollection;

const isTlaValue = (slots: ObjectSlots) => typeof slots !== "object" || "kind" in slots;

const getSlotsTla = (slots: Value): Value =>
  typeof slots === "number" ? registers.constants.makeData([toTla(slots)]) : slots;

const withRow = <Row extends ObjectRow | EnvironmentRow, Result>(
  row: Row,
  use: (row: Row) => Result,
): Result => {
  const heap = registers.nativeHeap;
  const constants = registers.constants;
  registers.nativeHeap = row.heap;
  registers.constants = row.constants;
  try {
    return use(row);
  } finally {
    registers.nativeHeap = heap;
    registers.constants = constants;
  }
};

const addReached = (value: Value, reached: Set<Value>) => {
  const stack = [value];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (typeof next !== "object" || reached.has(next)) continue;
    if (next.kind === "Set") {
      reached.add(next);
      for (let index = 0; index < next.elements.length; index++) stack.push(next.elements[index]);
    }
    if (next.kind === "Function") {
      reached.add(next);
      for (let index = 0; index < next.domain.length; index++) {
        stack.push(next.domain[index], next.range[index]);
      }
    }
  }
};

const checkSharedParts = <Row extends ObjectRow | EnvironmentRow>(
  row: Row,
  build: (row: Row) => Value,
) => {
  const parts = row.getSharedParts();
  if (parts === undefined) return;
  const first = new Set<Value>();
  addReached(withRow(row, build), first);
  const second = new Set<Value>();
  addReached(withRow(row, build), second);
  const listed = new Set<Value>();
  for (const part of parts.keys.concat(parts.items)) addReached(part, listed);
  const shared = [...first].filter((value) => second.has(value));
  if (shared.length !== listed.size || shared.some((value) => !listed.has(value))) {
    throw new TlaStepEngineDifferenceError(
      `The step engine marks ${listed.size} values that a heap row shares, where its record shares ${shared.length}`,
    );
  }
};

const updateObject = (row: ObjectRow, base: FunctionValue): Value => {
  let record: Value = base;
  const set = (path: Value[], value: Value) => {
    record = updateFunction(record, path, 0, () => value);
  };
  const proto = row.proto;
  const baseProto = fromTla(getFieldOf(base, FIELDS.proto));
  if (proto !== baseProto) set(["proto"], toTla(proto));
  if (row.ext !== getField(base, FIELDS.ext)) set(["ext"], row.ext);
  if (row.slots !== getField(base, FIELDS.slots)) set(["slots"], getSlotsTla(row.slots));
  if (row.privs !== getField(base, FIELDS.privs)) set(["privs"], row.privs);
  if (row.objectClass !== getField(base, FIELDS.class)) set(["class"], row.objectClass);
  const keys = row.keys;
  if (keys !== undefined && !isSameKeys(keys, getList(row.keysTla))) {
    set(["keys"], createTuple(keys.map(getKeyTla)));
  }
  const applyBucketUpdate = (bucket: number, written: NamedBucket) => {
    const source = lookup(row.propsTla, bucket);
    const entries: [Value, Value][] = [];
    for (const [key, descriptor] of written) entries.push([getKeyTla(key), toTla(descriptor)]);
    if (source === undefined) {
      const added = entries.length === 0 ? registers.constants.emptyTuple : createFunction(entries);
      record = updateFunction(record, ["props"], 0, (props) =>
        combineFunctions(createFunction([[bucket, added]]), getFunction(props)),
      );
      return;
    }
    if (!isFunctionValue(source)) throw new TlaStepEngineFallback("a lazy bucket");
    let bucketValue: Value = source;
    let kept = 0;
    const added: [Value, Value][] = [];
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      const found = lookup(source, entry[0]);
      if (found === undefined) added.push(entry);
      else kept++;
    }
    if (kept < source.domain.length) {
      bucketValue = entries.length === 0 ? registers.constants.emptyTuple : createFunction(entries);
    } else {
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        const found = lookup(source, entry[0]);
        if (found !== undefined && found !== entry[1])
          bucketValue = updateFunction(bucketValue, [entry[0]], 0, () => entry[1]);
      }
      if (added.length > 0)
        bucketValue = combineFunctions(createFunction(added), getFunction(bucketValue));
    }
    if (bucketValue !== source) set(["props", bucket], bucketValue);
  };
  if (row.namedBucket !== undefined) applyBucketUpdate(NAMED, row.namedBucket);
  for (const [bucket, written] of row.buckets ?? []) applyBucketUpdate(bucket, written);
  return record;
};

const buildObject = (row: ObjectRow): Value => {
  const emptyTuple = registers.constants.emptyTuple;
  let props = row.propsTla;
  const namedBucket = row.namedBucket;
  const buckets = row.buckets;
  if (namedBucket !== undefined || buckets !== undefined) {
    const pairs: [Value, Value][] = [];
    const source = row.propsTla;
    if (isFunctionValue(source)) {
      for (let index = 0; index < source.domain.length; index++) {
        const bucket = source.domain[index];
        if (
          typeof bucket !== "number" ||
          (bucket === NAMED ? namedBucket === undefined : buckets?.has(bucket) !== true)
        ) {
          pairs.push([source.domain[index], source.range[index]]);
        }
      }
    }
    if (namedBucket !== undefined) {
      const entries: [Value, Value][] = [];
      for (const [key, descriptor] of namedBucket)
        entries.push([getKeyTla(key), toTla(descriptor)]);
      pairs.push([NAMED, entries.length === 0 ? emptyTuple : createFunction(entries)]);
    }
    if (buckets !== undefined) {
      for (const [bucket, written] of buckets) {
        const entries: [Value, Value][] = [];
        for (const [key, descriptor] of written) entries.push([getKeyTla(key), toTla(descriptor)]);
        pairs.push([bucket, entries.length === 0 ? emptyTuple : createFunction(entries)]);
      }
    }
    props = pairs.length === 0 ? emptyTuple : createFunction(pairs);
  }
  const keys = row.keys;
  const fields: Value[] = [
    toTla(row.proto),
    row.ext,
    props,
    keys === undefined ? row.keysTla : createTuple(keys.map(getKeyTla)),
    row.objectClass,
    getSlotsTla(row.slots),
    row.privs,
  ];
  if (!row.isRandomKeyed) return registers.constants.makeObjectRecord(fields);
  fields.push(true);
  return registers.constants.makeRandomKeyedObjectRecord(fields);
};

const deriveObject = (row: ObjectRow) =>
  row.base === undefined ? buildObject(row) : updateObject(row, row.base);

const getObjectParts = (row: ObjectRow): SharedParts => {
  const keys: Value[] = [];
  const items: Value[] = [];
  const emptyTuple = registers.constants.emptyTuple;
  const namedBucket = row.namedBucket;
  const buckets = row.buckets;
  if (namedBucket === undefined && buckets === undefined) items.push(row.propsTla);
  else {
    const source = row.propsTla;
    let pairCount = (namedBucket === undefined ? 0 : 1) + (buckets?.size ?? 0);
    if (isFunctionValue(source)) {
      for (let index = 0; index < source.domain.length; index++) {
        const bucket = source.domain[index];
        if (
          typeof bucket !== "number" ||
          (bucket === NAMED ? namedBucket === undefined : buckets?.has(bucket) !== true)
        ) {
          keys.push(bucket);
          items.push(source.range[index]);
          pairCount++;
        }
      }
    }
    if (namedBucket !== undefined) {
      for (const [key, descriptor] of namedBucket) {
        keys.push(getKeyTla(key));
        items.push(toTla(descriptor));
      }
      if (namedBucket.size === 0) items.push(emptyTuple);
    }
    if (buckets !== undefined) {
      for (const written of buckets.values()) {
        for (const [key, descriptor] of written) {
          keys.push(getKeyTla(key));
          items.push(toTla(descriptor));
        }
        if (written.size === 0) items.push(emptyTuple);
      }
    }
    if (pairCount === 0) items.push(emptyTuple);
  }
  const rowKeys = row.keys;
  if (rowKeys === undefined) items.push(row.keysTla);
  else for (const key of rowKeys) items.push(getKeyTla(key));
  items.push(toTla(row.proto));
  if (typeof row.slots !== "number") items.push(row.slots);
  else if (
    Number.isInteger(row.slots) &&
    row.slots >= -1 &&
    row.slots <= 256 &&
    !Object.is(row.slots, -0)
  ) {
    items.push(toTla(row.slots));
  } else if (hasNoLimbs(row.slots)) {
    items.push(emptyTuple);
  }
  items.push(row.privs);
  return { keys, items };
};

class ObjectRow extends LazyRangeFunction implements FunctionValue {
  readonly kind = "Function";
  domain: Value[];
  hash = 0;
  fingerprint = 0;
  writtenKeys: Value[] | undefined;
  functionClass: FunctionValue["functionClass"];
  shape: number;
  flags = VALUE_LAZY_RANGE;
  readonly heap: NativeHeap;
  readonly constants: Constants;
  base: FunctionValue | undefined;
  readonly proto: NativeValue;
  readonly ext: boolean;
  readonly isRandomKeyed: boolean;
  readonly objectClass: string;
  readonly slots: Value;
  readonly privs: Value;
  propsTla: Value;
  keysTla: Value;
  namedBucket: NamedBucket | undefined;
  buckets: Buckets | undefined;
  keys: HeapKey[] | undefined;
  reads: Map<NKey, NDesc | null> | undefined;
  made: FunctionValue | undefined = undefined;

  constructor(heap: NativeHeap, id: number) {
    super();
    const constants = registers.constants;
    const base = heap.objectBase[id];
    const isRandomKeyed = heap.isRandomKeyed[id];
    const made = isRandomKeyed ? constants.makeRandomKeyedObjectRecord : constants.makeObjectRecord;
    this.domain = base === undefined ? made.names : base.domain;
    this.writtenKeys = base === undefined ? made.writtenKeys : base.writtenKeys;
    this.functionClass = base === undefined ? "record" : base.functionClass;
    this.shape = base === undefined ? made.shape : getShape(base);
    this.heap = heap;
    this.constants = constants;
    this.base = base;
    this.proto = heap.proto[id];
    this.ext = heap.ext[id];
    this.isRandomKeyed = isRandomKeyed;
    this.objectClass = getString(heap.objectClass[id]);
    this.slots = heap.getStoredSlots(id);
    this.privs = heap.privs[id];
    this.propsTla = heap.propsTla[id];
    this.keysTla = heap.keysTla[id];
    this.namedBucket = heap.namedBuckets[id];
    this.buckets = heap.buckets[id];
    this.keys = heap.keys[id];
    this.reads = heap.reads[id];
  }

  get range(): Value[] {
    if (this.made === undefined) {
      this.made = getFunction(withRow(this, deriveObject));
      finishLazyRange(this, this.made);
      rebaseObject(this, this.made);
    }
    return this.made.range;
  }

  getSharedParts() {
    return this.base === undefined ? withRow(this, getObjectParts) : undefined;
  }
}

const rebaseObject = (row: ObjectRow, made: FunctionValue) => {
  const namedBucket = row.namedBucket;
  const buckets = row.buckets;
  const reads = row.reads;
  if (reads !== undefined) {
    const rebased = new Map<NKey, NDesc | null>();
    for (const [key, read] of reads) {
      const bucket = typeof key === "string" ? getBucket(key) : NAMED;
      const written = bucket === NAMED ? namedBucket : buckets?.get(bucket);
      const descriptor = written === undefined ? read : written.get(key);
      if (descriptor !== undefined) rebased.set(key, descriptor);
    }
    row.reads = rebased;
  }
  row.base = made;
  row.propsTla = getFieldOf(made, FIELDS.props);
  row.keysTla = getFieldOf(made, FIELDS.keys);
  row.namedBucket = undefined;
  row.buckets = undefined;
  row.keys = undefined;
};

export const getObjectClass = (record: Value | undefined) =>
  record instanceof ObjectRow ? record.objectClass : getField(record, FIELDS.class);

export const getObjectSlots = (record: Value | undefined) =>
  record instanceof ObjectRow ? record.slots : getField(record, FIELDS.slots);

const hasBindingsField = (base: FunctionValue) => getField(base, FIELDS.b) !== undefined;

const updateEnvironment = (row: EnvironmentRow, base: FunctionValue): Value => {
  const shape = base.writtenKeys === undefined ? getShape(base) : 0;
  let bindingsValue: Value | undefined;
  const written = row.bindings;
  const source = row.bindingsTla;
  if (written !== undefined && isFunctionValue(source)) {
    let bindings: Value = source;
    const added: [Value, Value][] = [];
    forEachBinding(written, (binding, name) => {
      const key = stringToUnits(name);
      const value = bindingToTla(binding);
      const found = lookup(source, key);
      if (found === value) return;
      if (found === undefined) added.push([key, value]);
      else bindings = updateFunction(bindings, [key], 0, () => value);
    });
    if (added.length > 0) bindings = combineFunctions(createFunction(added), getFunction(bindings));
    if (bindings !== source) bindingsValue = bindings;
  }
  if (shape > 0) {
    const baseRange = base.range;
    let range: Value[] | undefined;
    const kindSlot = FIELDS.kind.slots[shape];
    if (kindSlot !== -1 && baseRange[kindSlot] !== row.environmentKind) {
      range = baseRange.slice();
      range[kindSlot] = row.environmentKind;
    }
    const outerSlot = FIELDS.outer.slots[shape];
    if (outerSlot !== -1 && (range ?? baseRange)[outerSlot] !== row.outer) {
      range ??= baseRange.slice();
      range[outerSlot] = row.outer;
    }
    const names = row.names;
    const values = row.values;
    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      if (name === "kind" || name === "outer") continue;
      const slot = getFieldSlots(name)[shape];
      if (slot !== -1 && (range ?? baseRange)[slot] !== values[index]) {
        range ??= baseRange.slice();
        range[slot] = values[index];
      }
    }
    if (bindingsValue !== undefined) {
      const bindingsSlot = FIELDS.b.slots[shape];
      if (bindingsSlot !== -1 && (range ?? baseRange)[bindingsSlot] !== bindingsValue) {
        range ??= baseRange.slice();
        range[bindingsSlot] = bindingsValue;
      }
    }
    return range === undefined ? base : setRecordFields(base, range);
  }
  let record: Value = base;
  const set = (path: Value[], value: Value) => {
    record = updateFunction(record, path, 0, () => value);
  };
  if (row.environmentKind !== getField(base, FIELDS.kind)) set(["kind"], row.environmentKind);
  if (row.outer !== getField(base, FIELDS.outer)) set(["outer"], row.outer);
  const names = row.names;
  const values = row.values;
  for (let index = 0; index < names.length; index++) {
    if (names[index] === "kind" || names[index] === "outer") continue;
    if (values[index] !== getField(base, createField(names[index]))) {
      set([names[index]], values[index]);
    }
  }
  if (bindingsValue !== undefined) set(["b"], bindingsValue);
  return record;
};

const buildEnvironment = (row: EnvironmentRow, builtShape: Shape): Value => {
  const names = row.names;
  const sourceValues = row.values;
  const count = names.length;
  if (row.hasBindings) {
    let bindings = row.bindingsTla === 0 ? registers.constants.emptyTuple : row.bindingsTla;
    const native = row.bindings;
    if (native !== undefined) {
      if (isBindingStoreEmpty(native)) {
        bindings = registers.constants.emptyTuple;
      } else {
        const entries: [Value, Value][] = [];
        forEachBinding(native, (binding, name) => {
          entries.push([stringToUnits(name), bindingToTla(binding)]);
        });
        bindings = createFunction(entries);
      }
    }
    if (count === 2 && names[0] === "kind" && names[1] === "outer") {
      return builtShape([row.environmentKind, row.outer, bindings]);
    }
    const values: Value[] = [];
    for (let index = 0; index < count; index++) {
      const name = names[index];
      if (name === "kind") {
        values.push(row.environmentKind);
      } else if (name === "outer") {
        values.push(row.outer);
        values.push(bindings);
      } else {
        values.push(sourceValues[index]);
      }
    }
    return builtShape(values);
  }
  const values: Value[] = [];
  for (let index = 0; index < count; index++) {
    const name = names[index];
    values.push(
      name === "kind" ? row.environmentKind : name === "outer" ? row.outer : sourceValues[index],
    );
  }
  return builtShape(values);
};

const deriveEnvironment = (row: EnvironmentRow) =>
  row.builtShape === undefined
    ? updateEnvironment(row, getFunction(row.base))
    : buildEnvironment(row, row.builtShape);

const getEnvironmentParts = (row: EnvironmentRow): SharedParts => {
  const items: Value[] = [];
  for (let index = 0; index < row.names.length; index++) {
    if (row.names[index] !== "kind" && row.names[index] !== "outer") items.push(row.values[index]);
  }
  const native = row.bindings;
  if (row.hasBindings && native === undefined) {
    items.push(row.bindingsTla === 0 ? registers.constants.emptyTuple : row.bindingsTla);
  }
  if (row.hasBindings && native !== undefined) {
    forEachBinding(native, (binding) => items.push(bindingToTla(binding)));
    if (isBindingStoreEmpty(native)) items.push(registers.constants.emptyTuple);
  }
  return { keys: [], items };
};

class EnvironmentRow extends LazyRangeFunction implements FunctionValue {
  readonly kind = "Function";
  domain: Value[];
  hash = 0;
  fingerprint = 0;
  writtenKeys: Value[] | undefined;
  functionClass: FunctionValue["functionClass"];
  shape: number;
  flags = VALUE_LAZY_RANGE;
  readonly heap: NativeHeap;
  readonly constants: Constants;
  base: FunctionValue | undefined;
  builtShape: Shape | undefined;
  readonly environmentKind: string;
  readonly outer: number;
  readonly names: string[];
  readonly values: Value[];
  bindingsTla: Value;
  bindings: BindingStore | undefined;
  bindingReads: Map<string, NBinding | null> | undefined;
  readonly hasBindings: boolean;
  made: FunctionValue | undefined = undefined;

  constructor(heap: NativeHeap, id: number) {
    super();
    const base = heap.environmentBase[id];
    const hasBindings = heap.hasBindings[id];
    const isUpdated = base !== undefined && hasBindingsField(base) === hasBindings;
    const builtShape = isUpdated
      ? undefined
      : (heap.environmentShape[id] ??
        createShape(getBuiltNames(heap.environmentNames[id], hasBindings)));
    this.domain = builtShape === undefined ? getFunction(base).domain : builtShape.names;
    this.writtenKeys =
      builtShape === undefined ? getFunction(base).writtenKeys : builtShape.writtenKeys;
    this.functionClass = builtShape === undefined ? getFunction(base).functionClass : "record";
    this.shape = builtShape === undefined ? getShape(getFunction(base)) : builtShape.shape;
    this.heap = heap;
    this.constants = registers.constants;
    this.base = base;
    this.builtShape = builtShape;
    this.environmentKind = getString(heap.kind[id]);
    this.outer = heap.outer[id];
    this.names = heap.environmentNames[id];
    this.values = heap.environmentValues[id];
    this.bindingsTla = heap.bindingsTla[id];
    this.bindings = heap.bindings[id];
    this.bindingReads = heap.bindingReads[id];
    this.hasBindings = hasBindings;
  }

  get range(): Value[] {
    if (this.made === undefined) {
      this.made = getFunction(withRow(this, deriveEnvironment));
      finishLazyRange(this, this.made);
      rebaseEnvironment(this, this.made);
    }
    return this.made.range;
  }

  getSharedParts() {
    return this.builtShape === undefined ? undefined : withRow(this, getEnvironmentParts);
  }
}

const rebaseEnvironment = (row: EnvironmentRow, made: FunctionValue) => {
  const bindings = row.bindings;
  const reads = row.bindingReads;
  if (reads !== undefined) {
    const rebased = new Map<string, NBinding | null>();
    for (const [name, read] of reads) {
      rebased.set(name, getBindingFromStore(bindings, name) ?? read);
    }
    row.bindingReads = rebased;
  }
  row.base = made;
  row.builtShape = undefined;
  if (row.hasBindings) row.bindingsTla = getFieldOf(made, FIELDS.b);
  row.bindings = undefined;
};

// V8 turns an array that is mostly holes into a dictionary when it grows.
const reserveIds = (values: unknown[], size: number) => {
  for (let id = values.length; id <= size; id++) values.push(undefined);
};

export class NativeHeap {
  state: FunctionValue;
  objectPages: Value[] = [];
  environmentPages: Value[] = [];
  baseObjectSize = 0;
  baseEnvironmentSize = 0;
  objectSize = 0;
  environmentSize = 0;
  private objectReserved = -1;
  private environmentReserved = -1;
  envsHeld = 0;
  isWritten = false;
  objectMark = 0;
  environmentMark = 0;
  realmId: Value = 0;
  fields = new Map<string, Value>();
  completion = new NCompletion("normal", undefined, 0);
  readonly iterateCompletion = new NCompletion("iterate", undefined, 0, undefined);
  frame: NativeValue[] | undefined = undefined;
  frameTla: Value | undefined = undefined;
  callers: NFrame | Value = 0;
  isCallersRead = false;
  refs: NObj[] = [];
  madeRefs: NObj[] = [];

  objectSource: (FunctionValue | undefined)[] = [];
  objectBase: (FunctionValue | undefined)[] = [];
  objectClass: (string | undefined)[] = [];
  proto: NativeValue[] = [];
  ext: boolean[] = [];
  isRandomKeyed: boolean[] = [];
  private randomKeyPool: NRandomKey[] = [];
  slots: ObjectSlots[] = [];
  privs: Value[] = [];
  propsTla: Value[] = [];
  keysTla: Value[] = [];
  namedBuckets: (NamedBucket | undefined)[] = [];
  sharedNamedBuckets: (NamedBucket | undefined)[] = [];
  buckets: (Buckets | undefined)[] = [];
  sharedBuckets: (Buckets | undefined)[] = [];
  reads: (Map<NKey, NDesc | null> | undefined)[] = [];
  namedPropCache: (Map<NKey, NDesc | null> | undefined)[] = [];
  keys: (HeapKey[] | undefined)[] = [];
  objectChecked: (Int32Array | undefined)[] = [];
  dirtyObjects: number[] = [];
  isObjectDirty: boolean[] = [];

  environmentSource: (FunctionValue | undefined)[] = [];
  environmentBase: (FunctionValue | undefined)[] = [];
  kind: (string | undefined)[] = [];
  outer: number[] = [];
  environmentNames: string[][] = [];
  environmentShape: (Shape | undefined)[] = [];
  environmentValues: Value[][] = [];
  bindingsTla: Value[] = [];
  bindings: (BindingStore | undefined)[] = [];
  sharedBindings: (BindingStore | undefined)[] = [];
  bindingReads: (Map<string, NBinding | null> | undefined)[] = [];
  hasBindings: boolean[] = [];
  environmentChecked: (Int32Array | undefined)[] = [];
  dirtyEnvironments: number[] = [];
  isEnvironmentDirty: boolean[] = [];
  isEnvironmentShared: boolean[] = [];
  objectPageSeen: (Value | undefined)[] = [];
  environmentPageSeen: (Value | undefined)[] = [];
  objectValidEpoch: Int32Array = new Int32Array(256);
  envValidEpoch: Int32Array = new Int32Array(256);
  objectEpoch = 1;
  envEpoch = 1;
  private intrinsicRealm: Value | undefined;
  private intrinsicIds: Map<string, number> | undefined;
  private readonly immutablePropsCache = new WeakMap<FunctionValue, Map<NKey, NDesc | null>>();

  constructor(state: FunctionValue) {
    this.state = state;
    this.readState(state);
  }

  private readState(state: FunctionValue) {
    this.state = state;
    const objs = getFieldOf(state, FIELDS.objs);
    const envs = getFieldOf(state, FIELDS.envs);
    this.objectPages = getList(getFieldOf(objs, FIELDS.pages));
    this.environmentPages = getList(getFieldOf(envs, FIELDS.pages));
    this.baseObjectSize = this.objectSize = getNumber(getField(objs, FIELDS.size));
    this.baseEnvironmentSize = this.environmentSize = getNumber(getField(envs, FIELDS.size));
    this.envsHeld = getNumber(getField(state, FIELDS.envsHeld));
    this.isWritten = getFieldOf(state, FIELDS.written) === true;
    const mark = getFieldOf(state, FIELDS.writeMark);
    this.objectMark = getNumber(getField(mark, FIELDS.objects));
    this.environmentMark = getNumber(getField(mark, FIELDS.environments));
    this.realmId = getFieldOf(state, FIELDS.realmId);
    if (this.fields.size > 0) this.fields.clear();
    if (this.objectEpoch === 0x7fffffff) {
      this.objectValidEpoch.fill(0);
      this.objectEpoch = 1;
    } else {
      this.objectEpoch++;
    }
    if (this.envEpoch === 0x7fffffff) {
      this.envValidEpoch.fill(0);
      this.envEpoch = 1;
    } else {
      this.envEpoch++;
    }
    if (this.objectSize > this.objectReserved) this.reserveObjects();
    if (this.environmentSize > this.environmentReserved) this.reserveEnvironments();
  }

  private ensureObjectEpochCapacity(id: number) {
    if (id < this.objectValidEpoch.length) return;
    let nextLen = Math.max(256, this.objectValidEpoch.length);
    while (nextLen <= id) nextLen *= 2;
    const grown = new Int32Array(nextLen);
    grown.set(this.objectValidEpoch);
    this.objectValidEpoch = grown;
  }

  private ensureEnvEpochCapacity(id: number) {
    if (id < this.envValidEpoch.length) return;
    let nextLen = Math.max(256, this.envValidEpoch.length);
    while (nextLen <= id) nextLen *= 2;
    const grown = new Int32Array(nextLen);
    grown.set(this.envValidEpoch);
    this.envValidEpoch = grown;
  }

  private reserveObjects() {
    const size = this.objectSize;
    this.objectReserved = size;
    reserveIds(this.refs, size);
    reserveIds(this.objectSource, size);
    reserveIds(this.objectBase, size);
    reserveIds(this.objectClass, size);
    reserveIds(this.proto, size);
    reserveIds(this.ext, size);
    reserveIds(this.isRandomKeyed, size);
    reserveIds(this.slots, size);
    reserveIds(this.privs, size);
    reserveIds(this.propsTla, size);
    reserveIds(this.keysTla, size);
    reserveIds(this.namedBuckets, size);
    reserveIds(this.sharedNamedBuckets, size);
    reserveIds(this.buckets, size);
    reserveIds(this.sharedBuckets, size);
    reserveIds(this.reads, size);
    reserveIds(this.namedPropCache, size);
    reserveIds(this.keys, size);
    reserveIds(this.isObjectDirty, size);
    this.ensureObjectEpochCapacity(size);
  }

  private reserveEnvironments() {
    const size = this.environmentSize;
    this.environmentReserved = size;
    reserveIds(this.environmentSource, size);
    reserveIds(this.environmentBase, size);
    reserveIds(this.kind, size);
    reserveIds(this.outer, size);
    reserveIds(this.environmentNames, size);
    reserveIds(this.environmentShape, size);
    reserveIds(this.environmentValues, size);
    reserveIds(this.bindingsTla, size);
    reserveIds(this.bindings, size);
    reserveIds(this.sharedBindings, size);
    reserveIds(this.bindingReads, size);
    reserveIds(this.hasBindings, size);
    reserveIds(this.isEnvironmentDirty, size);
    reserveIds(this.isEnvironmentShared, size);
    this.ensureEnvEpochCapacity(size);
  }

  private checkObject(id: number) {
    if (this.objectValidEpoch[id] === this.objectEpoch) return;
    this.checkObjectSlow(id);
  }

  private checkObjectSlow(id: number) {
    const page = (id - 1) >> PAGE_BITS;
    if (this.objectPageSeen[page] !== this.objectPages[page]) this.seeObjectPage(page);
    const checked = this.objectChecked[page];
    const slot = (id - 1) & (PAGE_SIZE - 1);
    if (checked !== undefined && ((checked[slot >> 5] >>> (slot & 31)) & 1) === 0) {
      checked[slot >> 5] |= 1 << (slot & 31);
      this.validateObject(id, this.objectPages[page], slot);
    }
    if (this.objectClass[id] === undefined) this.fault(id);
    if (id >= this.objectValidEpoch.length) this.ensureObjectEpochCapacity(id);
    this.objectValidEpoch[id] = this.objectEpoch;
  }

  private seeObjectPage(page: number) {
    this.objectPageSeen[page] = this.objectPages[page];
    const checked = this.objectChecked[page];
    if (checked === undefined) this.objectChecked[page] = new Int32Array(PAGE_SIZE / 32);
    else checked.fill(0);
  }

  private validateObject(id: number, current: Value | undefined, slot: number) {
    if (
      this.objectClass[id] !== undefined &&
      this.isObjectDirty[id] !== true &&
      (id > this.objectSize ||
        current === undefined ||
        slot >= getPageLength(current) ||
        getRecordAt(current, slot) !== this.objectSource[id])
    ) {
      this.objectClass[id] = undefined;
    }
  }

  private checkEnvironment(id: number) {
    if (this.envValidEpoch[id] === this.envEpoch) return;
    this.checkEnvironmentSlow(id);
  }

  private checkEnvironmentSlow(id: number) {
    const page = (id - 1) >> PAGE_BITS;
    if (this.environmentPageSeen[page] !== this.environmentPages[page]) {
      this.seeEnvironmentPage(page);
    }
    const checked = this.environmentChecked[page];
    const slot = (id - 1) & (PAGE_SIZE - 1);
    if (checked !== undefined && ((checked[slot >> 5] >>> (slot & 31)) & 1) === 0) {
      checked[slot >> 5] |= 1 << (slot & 31);
      this.validateEnvironment(id, this.environmentPages[page], slot);
    }
    if (this.kind[id] === undefined) this.faultEnvironment(id);
    if (id >= this.envValidEpoch.length) this.ensureEnvEpochCapacity(id);
    this.envValidEpoch[id] = this.envEpoch;
  }

  private seeEnvironmentPage(page: number) {
    this.environmentPageSeen[page] = this.environmentPages[page];
    const checked = this.environmentChecked[page];
    if (checked === undefined) this.environmentChecked[page] = new Int32Array(PAGE_SIZE / 32);
    else checked.fill(0);
  }

  private validateEnvironment(id: number, current: Value | undefined, slot: number) {
    if (
      this.kind[id] !== undefined &&
      this.isEnvironmentDirty[id] !== true &&
      (id > this.environmentSize ||
        current === undefined ||
        slot >= getPageLength(current) ||
        getRecordAt(current, slot) !== this.environmentSource[id])
    ) {
      this.kind[id] = undefined;
    }
  }

  getRef(id: number) {
    this.refs[id] ??= new NObj(id);
    return this.refs[id];
  }

  makeRefTla(ref: NObj) {
    const made = registers.constants.makeObjectRef(["object", ref.id]);
    ref.tla = made;
    this.madeRefs.push(ref);
    return made;
  }

  getSymbol(id: number) {
    const symbols = registers.constants.symbols;
    symbols[id] ??= new NSym(id, registers.constants.makeObjectRef(["symbol", id]));
    return symbols[id];
  }

  getField(field: Field): Value {
    if (field.slots === FIELDS.realmId.slots) return this.realmId;
    return this.fields.get(field.name) ?? getFieldOf(this.state, field);
  }

  setField(name: string, value: Value) {
    this.fields.set(name, value);
  }

  getFrame(): NativeValue[] {
    if (this.frame === undefined) {
      const tla = getFieldOf(this.state, FIELDS.frame);
      this.frame = getList(tla).map(fromTla);
      this.frameTla = tla;
    }
    return this.frame;
  }

  getCallers(): NFrame | Value {
    if (!this.isCallersRead) {
      this.callers = getFieldOf(this.state, FIELDS.callers);
      this.isCallersRead = true;
    }
    return this.callers;
  }

  getCallersTla() {
    return getFrameTla(this.getCallers());
  }

  setCallers(callers: NFrame | Value) {
    this.callers = callers;
    this.isCallersRead = true;
  }

  private fault(id: number) {
    if (id < 1 || id > this.objectSize)
      throw new TlaStepEngineFallback("an object beyond the heap");
    const pages = this.objectPages;
    const record = getRecordAt(pages[(id - 1) >> PAGE_BITS], (id - 1) & (PAGE_SIZE - 1));
    if (!isFunctionValue(record)) throw new TlaStepEngineFallback("an object that isn't a record");
    this.decodeObject(id, record);
  }

  decodeObject(id: number, record: FunctionValue) {
    if (record instanceof ObjectRow && record.heap === this) {
      this.adoptObject(id, record);
      return;
    }
    this.objectSource[id] = record;
    this.objectBase[id] = record;
    this.objectClass[id] = getString(getFieldOf(record, FIELDS.class));
    this.proto[id] = fromTla(getFieldOf(record, FIELDS.proto));
    this.ext[id] = getFieldOf(record, FIELDS.ext) === true;
    this.isRandomKeyed[id] = getField(record, FIELDS.randomKeys) !== undefined;
    this.slots[id] = getFieldOf(record, FIELDS.slots);
    this.privs[id] = getFieldOf(record, FIELDS.privs);
    this.propsTla[id] = getFieldOf(record, FIELDS.props);
    this.keysTla[id] = getFieldOf(record, FIELDS.keys);
    this.namedBuckets[id] = undefined;
    this.sharedNamedBuckets[id] = undefined;
    this.buckets[id] = undefined;
    this.sharedBuckets[id] = undefined;
    this.reads[id] = undefined;
    this.namedPropCache[id] = undefined;
    this.keys[id] = undefined;
  }

  private adoptObject(id: number, row: ObjectRow) {
    this.objectSource[id] = row;
    this.objectBase[id] = row.base;
    this.objectClass[id] = row.objectClass;
    this.proto[id] = row.proto;
    this.ext[id] = row.ext;
    this.isRandomKeyed[id] = row.isRandomKeyed;
    this.slots[id] = row.slots;
    this.privs[id] = row.privs;
    this.propsTla[id] = row.propsTla;
    this.keysTla[id] = row.keysTla;
    this.namedBuckets[id] = row.namedBucket;
    this.sharedNamedBuckets[id] = row.namedBucket;
    this.buckets[id] = row.buckets;
    this.reads[id] = row.reads;
    this.namedPropCache[id] = undefined;
    this.keys[id] = row.keys;
    this.sharedBuckets[id] = row.buckets;
  }

  hasUnhandledRejection() {
    for (let index = 0; index < this.dirtyObjects.length; index++) {
      const id = this.dirtyObjects[index];
      if (this.objectClass[id] === "promise" && isRejection(this.getStoredSlots(id))) return true;
    }
    for (let first = 0; first < this.baseObjectSize; first += PAGE_SIZE) {
      const source = this.objectPages[first >> PAGE_BITS];
      const end = Math.min(PAGE_SIZE, this.baseObjectSize - first);
      const isCanonical = isCanonicalPage(source);
      const isRejectionFree =
        isCanonical && !source.hasRejection && source.writtenSlots === undefined;
      if (isRejectionFree && STEP_ENGINE_MODE !== "differential") continue;
      for (let word = 0; word << 5 < end; word++) {
        const bits =
          isCanonical && !isRejectionFree
            ? source.edges[REJECTION_BITS + word] | (source.writtenSlots?.[word] ?? 0)
            : -1;
        if (bits === 0) continue;
        for (let slot = word << 5; slot < end && slot < (word + 1) << 5; slot++) {
          if (
            ((bits >>> (slot & 31)) & 1) === 1 &&
            this.isObjectDirty[first + slot + 1] !== true &&
            isRejectedPromise(getRecordAt(source, slot))
          ) {
            if (isRejectionFree) {
              throw new TlaStepEngineDifferenceError(
                "The step engine skips a rejection on a page whose rejection bits are clear",
              );
            }
            return true;
          }
        }
      }
    }
    return false;
  }

  getIntrinsic(name: string): NObj {
    const realm = this.getField(FIELDS.realm);
    if (realm !== this.intrinsicRealm) {
      this.intrinsicRealm = realm;
      if (typeof realm === "object" && realm.kind === "Function") {
        const map = new Map<string, number>();
        for (let index = 0; index < realm.domain.length; index++) {
          const key = realm.domain[index];
          const value = realm.range[index];
          if (typeof key === "string" && typeof value === "number") map.set(key, value);
        }
        this.intrinsicIds = map;
      } else {
        this.intrinsicIds = undefined;
      }
    }
    const id = this.intrinsicIds?.get(name);
    if (id === undefined) throw new TlaStepEngineFallback(`an unknown intrinsic ${name}`);
    return this.getRef(id);
  }

  getObjectRecord(id: number): Value {
    this.checkObject(id);
    return this.objectSource[id] ?? this.makeObject(id);
  }

  setObjectRecord(id: number, record: Value) {
    if (!isFunctionValue(record)) throw new TlaStepEngineFallback("an object that isn't a record");
    this.checkObject(id);
    this.decodeObject(id, record);
    this.writeObject(id);
  }

  getClass(id: number): string {
    this.checkObject(id);
    return this.objectClass[id]!;
  }

  getProto(id: number): NativeValue {
    this.checkObject(id);
    return this.proto[id];
  }

  getSlots(id: number): Value {
    return getSlotsTla(this.getStoredSlots(id));
  }

  getStoredSlots(id: number): Value {
    this.checkObject(id);
    const slots = this.slots[id];
    if (isTlaValue(slots)) return slots;
    const snapshot = slots.toTla();
    this.slots[id] = snapshot;
    return snapshot;
  }

  getBufferSlots(id: number) {
    this.checkObject(id);
    const slots = this.slots[id];
    return isTlaValue(slots) || slots instanceof NBuffer ? slots : this.getStoredSlots(id);
  }

  getCollection(id: number, field: Field) {
    this.checkObject(id);
    const slots = this.slots[id];
    if (slots instanceof NCollection) return slots;
    if (!isTlaValue(slots)) return undefined;
    const collection = NCollection.read(slots, field);
    if (collection !== undefined) this.slots[id] = collection;
    return collection;
  }

  isExtensible(id: number) {
    this.checkObject(id);
    return this.ext[id];
  }

  resolvedObj: NObj | undefined = undefined;
  resolvedObjClass = "";

  getOwn(id: number, key: NKey): NDesc | undefined {
    if (this.objectValidEpoch[id] !== this.objectEpoch) this.checkObjectSlow(id);
    return this.getOwnUnchecked(id, key);
  }

  getOwnUnchecked(id: number, key: NKey): NDesc | undefined {
    let bucket: number;
    let written: NamedBucket | undefined;
    if (typeof key === "string") {
      const first = key.charCodeAt(0);
      if (first < 48 || first > 57) {
        written = this.namedBuckets[id];
        if (written !== undefined) {
          const descriptor = written.get(key);
          if (descriptor === undefined && this.isRandomKeyed[id]) {
            this.checkRandomKeys(id, key, NAMED);
          }
          return descriptor;
        }
        const namedCache = this.namedPropCache[id];
        if (namedCache !== undefined) {
          const cached = namedCache.get(key);
          if (cached !== undefined) {
            if (cached === null && this.isRandomKeyed[id]) {
              this.checkRandomKeys(id, key, NAMED);
            }
            return cached ?? undefined;
          }
        }
        bucket = NAMED;
      } else {
        bucket = getBucket(key);
        written = bucket === NAMED ? this.namedBuckets[id] : this.buckets[id]?.get(bucket);
        if (written !== undefined) {
          const descriptor = written.get(key);
          if (descriptor === undefined && this.isRandomKeyed[id]) {
            this.checkRandomKeys(id, key, bucket);
          }
          return descriptor;
        }
      }
    } else {
      written = this.namedBuckets[id];
      if (written !== undefined) {
        const descriptor = written.get(key);
        if (descriptor === undefined && this.isRandomKeyed[id]) {
          this.checkRandomKeys(id, key, NAMED);
        }
        return descriptor;
      }
      const namedCache = this.namedPropCache[id];
      if (namedCache !== undefined) {
        const cached = namedCache.get(key);
        if (cached !== undefined) {
          if (cached === null && this.isRandomKeyed[id]) {
            this.checkRandomKeys(id, key, NAMED);
          }
          return cached ?? undefined;
        }
      }
      bucket = NAMED;
    }
    let reads: Map<NKey, NDesc | null> | undefined;
    if (bucket !== NAMED) {
      reads = this.reads[id];
      const read = reads?.get(key);
      if (read !== undefined) return read ?? undefined;
    }
    const propsTla = this.propsTla[id];
    let props: Value | undefined;
    if (bucket === NAMED && typeof propsTla === "object" && propsTla.kind === "Function") {
      const domain = propsTla.domain;
      props = domain.length > 0 && domain[0] === NAMED ? propsTla.range[0] : undefined;
    } else {
      props = lookup(propsTla, bucket);
    }
    if (props === undefined) return undefined;
    const propsFn = typeof props === "object" && props.kind === "Function" ? props : undefined;
    let propCache: Map<NKey, NDesc | null> | undefined;
    if (propsFn !== undefined) {
      propCache = this.immutablePropsCache.get(propsFn);
      if (propCache !== undefined) {
        if (bucket === NAMED) this.namedPropCache[id] = propCache;
        const cached = propCache.get(key);
        if (cached !== undefined) {
          if (cached === null && this.isRandomKeyed[id]) this.checkRandomKeys(id, key, bucket);
          if (bucket !== NAMED) {
            if (reads === undefined) {
              reads = new Map();
              this.reads[id] = reads;
            }
            reads.set(key, cached);
          }
          return cached ?? undefined;
        }
      }
    }
    if (bucket !== NAMED && reads === undefined) {
      reads = new Map();
      this.reads[id] = reads;
    }
    const constants = registers.constants;
    const position =
      typeof key === "string"
        ? findUnitsPosition(
            props,
            key,
            constants.makeTyped.shape,
            constants.typedSlotType,
            constants.typedSlotValue,
          )
        : Number.NaN;
    const found = Number.isNaN(position)
      ? lookup(props, keyToTla(key))
      : position === -1
        ? undefined
        : propsFn !== undefined
          ? propsFn.range[position]
          : getFunction(props).range[position];
    const descriptor = found === undefined ? undefined : descriptorFromTla(found);
    if (descriptor === undefined && this.isRandomKeyed[id]) this.checkRandomKeys(id, key, bucket);
    const stored = descriptor ?? null;
    if (reads !== undefined) reads.set(key, stored);
    if (propsFn !== undefined) {
      if (propCache === undefined) {
        propCache = new Map();
        this.immutablePropsCache.set(propsFn, propCache);
      }
      if (bucket === NAMED) this.namedPropCache[id] = propCache;
      propCache.set(key, stored);
    }
    return descriptor;
  }

  findOrdinaryProperty(start: NObj, key: NKey): NDesc | undefined {
    const isNamed = typeof key !== "string" || key.charCodeAt(0) < 48 || key.charCodeAt(0) > 57;
    const classes = this.objectClass;
    const protos = this.proto;
    const namedBuckets = this.namedBuckets;
    const namedPropCache = this.namedPropCache;
    const isRandomKeyed = this.isRandomKeyed;
    let current: NObj = start;
    for (;;) {
      const id = current.id;
      if (this.objectValidEpoch[id] !== this.objectEpoch) this.checkObjectSlow(id);
      const objectClass = classes[id]!;
      if (
        objectClass !== "ordinary" &&
        objectClass !== "function" &&
        objectClass !== "array" &&
        objectClass !== "builtin" &&
        (objectClass === "proxy" ||
          objectClass === "arguments" ||
          objectClass === "typedArray" ||
          objectClass === "namespace" ||
          objectClass === "string" ||
          objectClass === "error")
      ) {
        this.resolvedObj = current;
        this.resolvedObjClass = objectClass;
        return undefined;
      }
      if (isNamed) {
        const written = namedBuckets[id];
        if (written !== undefined) {
          const descriptor = written.get(key);
          if (descriptor !== undefined) {
            this.resolvedObj = undefined;
            return descriptor;
          }
          if (isRandomKeyed[id]) this.checkRandomKeys(id, key, NAMED);
        } else {
          const namedCache = namedPropCache[id];
          if (namedCache !== undefined) {
            const cached = namedCache.get(key);
            if (cached !== undefined) {
              if (cached !== null) {
                this.resolvedObj = undefined;
                return cached;
              }
              if (isRandomKeyed[id]) this.checkRandomKeys(id, key, NAMED);
            } else {
              const descriptor = this.getOwnUnchecked(id, key);
              if (descriptor !== undefined) {
                this.resolvedObj = undefined;
                return descriptor;
              }
            }
          } else {
            const descriptor = this.getOwnUnchecked(id, key);
            if (descriptor !== undefined) {
              this.resolvedObj = undefined;
              return descriptor;
            }
          }
        }
      } else {
        const descriptor = this.getOwnUnchecked(id, key);
        if (descriptor !== undefined) {
          this.resolvedObj = undefined;
          return descriptor;
        }
      }
      const proto = protos[id];
      if (!(proto instanceof NObj)) {
        this.resolvedObj = undefined;
        return undefined;
      }
      current = proto;
    }
  }

  private checkRandomKeys(id: number, key: NKey, bucket: number) {
    if (typeof key !== "string" || bucket !== NAMED) return;
    const keys = this.readKeys(id);
    for (let index = 0; index < keys.length; index++) {
      const own = keys[index];
      if (own instanceof NRandomKey && !isDistinctFromRandom(own.value, key)) {
        throw new TlaStepEngineFallback("a key that may equal one made from Math.random");
      }
    }
  }

  private getCanonicalRandomKey(value: Value): NRandomKey {
    const pool = this.randomKeyPool;
    for (let index = 0; index < pool.length; index++) {
      if (valuesEqual(pool[index].value, value)) return pool[index];
    }
    const created = new NRandomKey(value);
    pool.push(created);
    return created;
  }

  private getOwnedHeapKey(value: Value): HeapKey {
    return isFunctionValue(value) && getField(value, FIELDS.host) !== undefined
      ? this.getCanonicalRandomKey(value)
      : keyFromTla(value);
  }

  getOwnRandom(id: number, key: Value): NDesc | undefined | null {
    this.checkObject(id);
    const written = this.namedBuckets[id];
    if (written !== undefined) {
      const canonical = this.getCanonicalRandomKey(key);
      const descriptor = written.get(canonical);
      if (descriptor !== undefined) return descriptor;
      for (const own of written.keys()) {
        if (typeof own === "string") {
          if (!isRandomDistinct(key, own)) return null;
        } else if (own instanceof NRandomKey) {
          if (!isRandomDistinct(key, own.value)) return null;
        }
      }
      return undefined;
    }
    const props = lookup(this.propsTla[id], NAMED);
    if (props === undefined) return undefined;
    const found = lookup(props, key);
    if (found !== undefined) return descriptorFromTla(found);
    const keys = this.readKeys(id);
    for (let index = 0; index < keys.length; index++) {
      const own = keys[index];
      if (typeof own === "string") {
        if (!isRandomDistinct(key, own)) return null;
      } else if (own instanceof NRandomKey) {
        if (!isRandomDistinct(key, own.value)) return null;
      }
    }
    return undefined;
  }

  putOwnRandom(id: number, key: Value, descriptor: NDesc): boolean {
    this.checkObject(id);
    const canonical = this.getCanonicalRandomKey(key);
    const written = this.getWrittenNamedBucket(id);
    if (!written.has(canonical)) {
      for (const own of written.keys()) {
        if (typeof own === "string") {
          if (!isRandomDistinct(key, own)) return false;
        } else if (own instanceof NRandomKey) {
          if (!isRandomDistinct(key, own.value)) return false;
        }
      }
      this.readKeys(id).push(canonical);
    }
    written.set(canonical, descriptor);
    if (!this.isRandomKeyed[id]) {
      this.isRandomKeyed[id] = true;
      this.objectBase[id] = undefined;
    }
    this.writeObject(id);
    return true;
  }

  private getWrittenNamedBucket(id: number): NamedBucket {
    const found = this.namedBuckets[id];
    if (found !== undefined) {
      if (found !== this.sharedNamedBuckets[id]) return found;
      const copy = new Map(found);
      this.namedBuckets[id] = copy;
      this.keys[id] = this.keys[id]?.slice();
      return copy;
    }
    const written = new Map<HeapKey, NDesc>();
    const source = this.propsTla[id];
    if (!isFunctionValue(source)) throw new TlaStepEngineFallback("a lazy function");
    const props = lookup(source, NAMED);
    if (props !== undefined) {
      if (!isFunctionValue(props)) throw new TlaStepEngineFallback("a lazy bucket");
      for (let index = 0; index < props.domain.length; index++) {
        written.set(
          this.getOwnedHeapKey(props.domain[index]),
          descriptorFromTla(props.range[index]),
        );
      }
    }
    this.namedBuckets[id] = written;
    this.keys[id] = this.keys[id]?.slice();
    return written;
  }

  private getWrittenBucket(id: number, bucket: number) {
    if (bucket === NAMED) return this.getWrittenNamedBucket(id);
    const shared = this.sharedBuckets[id];
    let buckets = this.buckets[id];
    if (buckets === undefined || buckets === shared) {
      buckets = new Map(buckets);
      this.buckets[id] = buckets;
      this.keys[id] = this.keys[id]?.slice();
    }
    const found = buckets.get(bucket);
    if (found !== undefined) {
      if (found !== shared?.get(bucket)) return found;
      const copy = new Map(found);
      buckets.set(bucket, copy);
      return copy;
    }
    const written = new Map<HeapKey, NDesc>();
    const source = this.propsTla[id];
    if (!isFunctionValue(source)) throw new TlaStepEngineFallback("a lazy function");
    const props = lookup(source, bucket);
    if (props !== undefined) {
      if (!isFunctionValue(props)) throw new TlaStepEngineFallback("a lazy bucket");
      for (let index = 0; index < props.domain.length; index++) {
        written.set(
          this.getOwnedHeapKey(props.domain[index]),
          descriptorFromTla(props.range[index]),
        );
      }
    }
    buckets.set(bucket, written);
    return written;
  }

  getIndexKeys(id: number): string[] {
    this.checkObject(id);
    const source = this.propsTla[id];
    if (!isFunctionValue(source)) throw new TlaStepEngineFallback("a lazy function");
    const buckets = this.buckets[id];
    const keys: string[] = [];
    for (let index = 0; index < source.domain.length; index++) {
      const bucket = source.domain[index];
      if (bucket === NAMED || (typeof bucket === "number" && buckets?.has(bucket) === true)) {
        continue;
      }
      const props = source.range[index];
      if (!isFunctionValue(props)) throw new TlaStepEngineFallback("a lazy bucket");
      for (let position = 0; position < props.domain.length; position++) {
        const key = keyFromTla(props.domain[position]);
        if (typeof key === "string") keys.push(key);
      }
    }
    for (const [bucket, written] of buckets ?? []) {
      if (bucket === NAMED) continue;
      for (const key of written.keys()) if (typeof key === "string") keys.push(key);
    }
    return keys;
  }

  getOwnKeys(id: number, kind: "all" | "strings" | "symbols" = "all"): NKey[] {
    const named = this.readKeys(id);
    if (this.isRandomKeyed[id] || !named.every(isNativeKey)) {
      throw new TlaStepEngineFallback("the keys of an object with a key made from Math.random");
    }
    const keys: NKey[] = kind === "symbols" ? [] : this.getIndexKeys(id).sort(compareIndexKeys);
    if (kind !== "symbols") {
      for (let index = 0; index < named.length; index++) {
        const key = named[index];
        if (typeof key === "string") keys.push(key);
      }
    }
    if (kind !== "strings") {
      for (let index = 0; index < named.length; index++) {
        const key = named[index];
        if (key instanceof NSym) keys.push(key);
      }
    }
    return keys;
  }

  private readKeys(id: number): HeapKey[] {
    this.checkObject(id);
    let keys = this.keys[id];
    if (keys === undefined) {
      const list = getList(this.keysTla[id]);
      keys = [];
      keys.length = list.length;
      for (let index = 0; index < list.length; index++)
        keys[index] = this.getOwnedHeapKey(list[index]);
      this.keys[id] = keys;
    }
    return keys;
  }

  putOwn(id: number, key: NKey, descriptor: NDesc) {
    if (this.objectValidEpoch[id] !== this.objectEpoch) this.checkObjectSlow(id);
    let bucket: number;
    let written: NamedBucket;
    if (typeof key === "string") {
      const first = key.charCodeAt(0);
      if (!(first >= 48 && first <= 57)) {
        bucket = NAMED;
        written = this.getWrittenNamedBucket(id);
      } else {
        bucket = getBucket(key);
        written =
          bucket === NAMED ? this.getWrittenNamedBucket(id) : this.getWrittenBucket(id, bucket);
      }
    } else {
      bucket = NAMED;
      written = this.getWrittenNamedBucket(id);
    }
    if (bucket === NAMED && !written.has(key)) this.readKeys(id).push(key);
    written.set(key, descriptor);
    this.writeObject(id);
  }

  dropOwn(id: number, key: NKey) {
    if (this.objectValidEpoch[id] !== this.objectEpoch) this.checkObjectSlow(id);
    let bucket: number;
    let written: NamedBucket;
    if (typeof key === "string") {
      const first = key.charCodeAt(0);
      if (!(first >= 48 && first <= 57)) {
        bucket = NAMED;
        written = this.getWrittenNamedBucket(id);
      } else {
        bucket = getBucket(key);
        written =
          bucket === NAMED ? this.getWrittenNamedBucket(id) : this.getWrittenBucket(id, bucket);
      }
    } else {
      bucket = NAMED;
      written = this.getWrittenNamedBucket(id);
    }
    if (written.delete(key) && bucket === NAMED) {
      const keys = this.readKeys(id);
      keys.splice(keys.indexOf(key), 1);
    }
    this.writeObject(id);
  }

  setProto(id: number, proto: NativeValue) {
    this.proto[id] = proto;
    this.writeObject(id);
  }

  setSlots(id: number, slots: Value | NBuffer) {
    this.slots[id] = slots;
    this.writeObject(id);
  }

  writeObject(id: number) {
    this.checkObject(id);
    this.objectSource[id] = undefined;
    if (this.isObjectDirty[id] !== true) {
      this.isObjectDirty[id] = true;
      this.dirtyObjects.push(id);
    }
    if (id <= this.objectMark) this.isWritten = true;
  }

  allocObject(proto: NativeValue, objectClass: string, slots: Value) {
    const id = ++this.objectSize;
    const emptyTuple = registers.constants.emptyTuple;
    this.objectSource[id] = undefined;
    this.objectBase[id] = undefined;
    this.objectClass[id] = objectClass;
    this.proto[id] = proto;
    this.ext[id] = true;
    this.isRandomKeyed[id] = false;
    this.slots[id] = slots;
    this.privs[id] = emptyTuple;
    this.propsTla[id] = emptyTuple;
    this.keysTla[id] = emptyTuple;
    this.namedBuckets[id] = undefined;
    this.sharedNamedBuckets[id] = undefined;
    this.buckets[id] = undefined;
    this.sharedBuckets[id] = undefined;
    this.reads[id] = undefined;
    this.namedPropCache[id] = undefined;
    this.keys[id] = undefined;
    this.isObjectDirty[id] = true;
    if (id >= this.objectValidEpoch.length) this.ensureObjectEpochCapacity(id);
    this.objectValidEpoch[id] = this.objectEpoch;
    this.dirtyObjects.push(id);
    this.envsHeld = this.environmentSize;
    return id;
  }

  allocRecord(record: Value) {
    if (!isFunctionValue(record)) throw new TlaStepEngineFallback("an object that isn't a record");
    const id = this.allocObject(
      fromTla(getFieldOf(record, FIELDS.proto)),
      getString(getFieldOf(record, FIELDS.class)),
      getFieldOf(record, FIELDS.slots),
    );
    this.ext[id] = getFieldOf(record, FIELDS.ext) === true;
    this.isRandomKeyed[id] = getField(record, FIELDS.randomKeys) !== undefined;
    this.privs[id] = getFieldOf(record, FIELDS.privs);
    this.propsTla[id] = getFieldOf(record, FIELDS.props);
    this.keysTla[id] = getFieldOf(record, FIELDS.keys);
    return id;
  }

  private faultEnvironment(id: number) {
    if (id < 1 || id > this.environmentSize) {
      throw new TlaStepEngineFallback("an environment beyond the heap");
    }
    const page = this.environmentPages[(id - 1) >> PAGE_BITS];
    const record = getRecordAt(page, (id - 1) & (PAGE_SIZE - 1));
    if (!isFunctionValue(record)) {
      throw new TlaStepEngineFallback("an environment that isn't a record");
    }
    if (record instanceof EnvironmentRow && record.heap === this) {
      this.adoptEnvironment(id, record);
      return;
    }
    const names: string[] = [];
    const values: Value[] = [];
    let bindings: Value = 0;
    for (let index = 0; index < record.domain.length; index++) {
      const name = getString(record.domain[index]);
      if (name === "b") bindings = record.range[index];
      else {
        names.push(name);
        values.push(record.range[index]);
      }
    }
    this.environmentSource[id] = record;
    this.environmentBase[id] = record;
    this.kind[id] = getString(getFieldOf(record, FIELDS.kind));
    this.outer[id] = getNumber(getField(record, FIELDS.outer));
    this.environmentNames[id] = names;
    this.environmentShape[id] = undefined;
    this.environmentValues[id] = values;
    this.bindingsTla[id] = bindings;
    this.hasBindings[id] = bindings !== 0;
    this.bindings[id] = undefined;
    this.sharedBindings[id] = undefined;
    this.bindingReads[id] = undefined;
    this.isEnvironmentShared[id] = false;
  }

  private adoptEnvironment(id: number, row: EnvironmentRow) {
    this.environmentSource[id] = row;
    this.environmentBase[id] = row.base;
    this.kind[id] = row.environmentKind;
    this.outer[id] = row.outer;
    this.environmentNames[id] = row.names;
    this.environmentShape[id] = row.builtShape;
    this.environmentValues[id] = row.values;
    this.bindingsTla[id] = row.bindingsTla;
    this.hasBindings[id] = row.hasBindings;
    this.bindings[id] = row.bindings;
    this.sharedBindings[id] = row.bindings;
    this.bindingReads[id] = row.bindingReads;
    this.isEnvironmentShared[id] = true;
  }

  private ownEnvironmentValues(id: number) {
    if (!this.isEnvironmentShared[id]) return;
    this.environmentValues[id] = this.environmentValues[id].slice();
    this.isEnvironmentShared[id] = false;
  }

  getKind(id: number): string {
    this.checkEnvironment(id);
    return this.kind[id]!;
  }

  getOuter(id: number): number {
    this.checkEnvironment(id);
    return this.outer[id];
  }

  resolvedEnvId = 0;
  resolvedEnvKind = "";

  private readTlaBinding(id: number, name: string): NBinding | undefined {
    let reads = this.bindingReads[id];
    if (reads === undefined) {
      reads = new Map();
      this.bindingReads[id] = reads;
    }
    const read = reads.get(name);
    if (read !== undefined) return read ?? undefined;
    const source = this.bindingsTla[id];
    const position = findUnitsPosition(source, name, 0);
    const found = Number.isNaN(position)
      ? lookup(source, stringToUnits(name))
      : position === -1
        ? undefined
        : getFunction(source).range[position];
    const binding = found === undefined ? undefined : bindingFromTla(found);
    reads.set(name, binding ?? null);
    return binding;
  }

  findBinding(start: number, name: string): NBinding | undefined {
    const kinds = this.kind;
    const outers = this.outer;
    const bindingsArr = this.bindings;
    const bindingsTlaArr = this.bindingsTla;
    let id = start;
    while (id !== 0) {
      if (this.envValidEpoch[id] !== this.envEpoch) this.checkEnvironmentSlow(id);
      const kind = kinds[id]!;
      if (kind === "declarative" || kind === "function" || kind === "module" || kind === "catch") {
        const written = getBindingFromStore(bindingsArr[id], name);
        if (written !== undefined) {
          this.resolvedEnvId = id;
          this.resolvedEnvKind = kind;
          return written;
        }
        if (bindingsTlaArr[id] !== 0) {
          const read = this.readTlaBinding(id, name);
          if (read !== undefined) {
            this.resolvedEnvId = id;
            this.resolvedEnvKind = kind;
            return read;
          }
        }
        id = outers[id];
        continue;
      }
      this.resolvedEnvId = id;
      this.resolvedEnvKind = kind;
      return undefined;
    }
    this.resolvedEnvId = 0;
    this.resolvedEnvKind = "";
    return undefined;
  }

  getEnvironmentField(id: number, name: string): Value {
    this.checkEnvironment(id);
    const index = this.environmentNames[id].indexOf(name);
    if (index === -1) throw new TlaStepEngineFallback(`an environment without ${name}`);
    return this.environmentValues[id][index];
  }

  setEnvironmentField(id: number, name: string, value: Value) {
    this.ownEnvironmentValues(id);
    const index = this.environmentNames[id].indexOf(name);
    if (index === -1) throw new TlaStepEngineFallback(`an environment without ${name}`);
    this.environmentValues[id][index] = value;
    this.writeEnvironment(id);
  }

  getBinding(id: number, name: string): NBinding | undefined {
    this.checkEnvironment(id);
    const written = getBindingFromStore(this.bindings[id], name);
    if (written !== undefined || this.bindingsTla[id] === 0) return written;
    return this.readTlaBinding(id, name);
  }

  setBinding(id: number, name: string, binding: NBinding) {
    this.checkEnvironment(id);
    let written = this.bindings[id];
    const shared = this.sharedBindings[id];
    if (written === undefined) {
      const source = this.bindingsTla[id];
      if (source !== 0 && !isFunctionValue(source)) {
        throw new TlaStepEngineFallback("lazy bindings");
      }
      const map = new Map<string, NBinding>();
      map.set(name, binding);
      this.bindings[id] = map;
      if (!this.hasBindings[id]) this.environmentShape[id] = undefined;
      this.hasBindings[id] = true;
      this.writeEnvironment(id);
      return;
    }
    if (!Array.isArray(written)) {
      if (written === shared) {
        if (written.size >= ENV_BUCKET_THRESHOLD) {
          written = promoteBindings(written);
          this.bindings[id] = written;
        } else {
          written = new Map(written);
          this.bindings[id] = written;
        }
      } else if (written.size >= ENV_BUCKET_THRESHOLD && !written.has(name)) {
        written = promoteBindings(written);
        this.bindings[id] = written;
      }
      if (!Array.isArray(written)) {
        written.set(name, binding);
        this.writeEnvironment(id);
        return;
      }
    }
    if (written === shared) {
      written = written.slice();
      this.bindings[id] = written;
    }
    const slot = hashBindingBucket(name);
    let bucket = written[slot];
    if (bucket === undefined) {
      bucket = new Map();
      written[slot] = bucket;
    } else if (Array.isArray(shared) && bucket === shared[slot]) {
      bucket = new Map(bucket);
      written[slot] = bucket;
    }
    bucket.set(name, binding);
    this.writeEnvironment(id);
  }

  writeEnvironment(id: number) {
    this.checkEnvironment(id);
    this.environmentSource[id] = undefined;
    if (this.isEnvironmentDirty[id] !== true) {
      this.isEnvironmentDirty[id] = true;
      this.dirtyEnvironments.push(id);
    }
    if (id <= this.environmentMark) this.isWritten = true;
  }

  allocEnvironment(kind: string, outer: number, layout: EnvironmentLayout, values: Value[]) {
    const id = ++this.environmentSize;
    this.environmentSource[id] = undefined;
    this.environmentBase[id] = undefined;
    this.kind[id] = kind;
    this.outer[id] = outer;
    this.environmentNames[id] = layout.names;
    this.environmentShape[id] = layout.builtShape;
    this.environmentValues[id] = values;
    this.bindingsTla[id] = 0;
    this.hasBindings[id] = true;
    this.bindings[id] = undefined;
    this.sharedBindings[id] = undefined;
    this.bindingReads[id] = undefined;
    this.isEnvironmentShared[id] = false;
    this.isEnvironmentDirty[id] = true;
    if (id >= this.envValidEpoch.length) this.ensureEnvEpochCapacity(id);
    this.envValidEpoch[id] = this.envEpoch;
    this.dirtyEnvironments.push(id);
    return id;
  }

  truncateEnvironments(size: number) {
    for (let id = size + 1; id <= this.environmentSize; id++) {
      this.kind[id] = undefined;
      this.isEnvironmentDirty[id] = false;
      if (id < this.envValidEpoch.length) this.envValidEpoch[id] = 0;
    }
    this.environmentSize = size;
  }

  makeObject(id: number): Value {
    const record = getFunction(withRow(new ObjectRow(this, id), deriveObject));
    this.decodeObject(id, record);
    return record;
  }

  private publishObject(id: number): Value {
    const row = new ObjectRow(this, id);
    if (STEP_ENGINE_MODE === "differential") checkSharedParts(row, deriveObject);
    this.objectSource[id] = row;
    this.sharedNamedBuckets[id] = row.namedBucket;
    this.sharedBuckets[id] = row.buckets;
    return row;
  }

  private publishEnvironment(id: number): Value {
    const row = new EnvironmentRow(this, id);
    if (STEP_ENGINE_MODE === "differential") checkSharedParts(row, deriveEnvironment);
    this.environmentSource[id] = row;
    this.sharedBindings[id] = row.bindings;
    this.isEnvironmentShared[id] = true;
    return row;
  }

  materialize(): FunctionValue {
    const objectHeap = this.materializeHeap(
      getFieldOf(this.state, FIELDS.objs),
      this.objectPages,
      this.baseObjectSize,
      this.objectSize,
      this.dirtyObjects,
      true,
    );
    const environmentHeap = this.materializeHeap(
      getFieldOf(this.state, FIELDS.envs),
      this.environmentPages,
      this.baseEnvironmentSize,
      this.environmentSize,
      this.dirtyEnvironments,
      false,
    );
    this.state = this.getStateWith(objectHeap, environmentHeap);
    this.objectPages = getList(getFieldOf(objectHeap, FIELDS.pages));
    this.environmentPages = getList(getFieldOf(environmentHeap, FIELDS.pages));
    this.baseObjectSize = this.objectSize;
    this.baseEnvironmentSize = this.environmentSize;
    const dirtyObjects = this.dirtyObjects;
    if (dirtyObjects.length > 0) {
      for (let index = 0; index < dirtyObjects.length; index++) {
        const id = dirtyObjects[index];
        this.isObjectDirty[id] = false;
        this.objectPageSeen[(id - 1) >> PAGE_BITS] = undefined;
      }
      if (this.objectEpoch === 0x7fffffff) {
        this.objectValidEpoch.fill(0);
        this.objectEpoch = 1;
      } else {
        this.objectEpoch++;
      }
    }
    const dirtyEnvironments = this.dirtyEnvironments;
    if (dirtyEnvironments.length > 0) {
      for (let index = 0; index < dirtyEnvironments.length; index++) {
        const id = dirtyEnvironments[index];
        this.isEnvironmentDirty[id] = false;
        this.environmentPageSeen[(id - 1) >> PAGE_BITS] = undefined;
      }
      if (this.envEpoch === 0x7fffffff) {
        this.envValidEpoch.fill(0);
        this.envEpoch = 1;
      } else {
        this.envEpoch++;
      }
    }
    dirtyObjects.length = 0;
    dirtyEnvironments.length = 0;
    const madeRefs = this.madeRefs;
    for (let index = 0; index < madeRefs.length; index++) madeRefs[index].tla = undefined;
    madeRefs.length = 0;
    if (this.fields.size > 0) this.fields.clear();
    return this.state;
  }

  getFieldState(): FunctionValue {
    return this.getStateWith(
      getFieldOf(this.state, FIELDS.objs),
      getFieldOf(this.state, FIELDS.envs),
    );
  }

  private getStateWith(objectHeap: Value, environmentHeap: Value): FunctionValue {
    const base = this.state;
    const shape = base.writtenKeys === undefined ? getShape(base) : 0;
    if (shape > 0) {
      const baseRange = base.range;
      let range: Value[] | undefined;
      const objsSlot = FIELDS.objs.slots[shape];
      if (objsSlot !== -1 && baseRange[objsSlot] !== objectHeap) {
        range = baseRange.slice();
        range[objsSlot] = objectHeap;
      }
      const envsSlot = FIELDS.envs.slots[shape];
      if (envsSlot !== -1 && (range ?? baseRange)[envsSlot] !== environmentHeap) {
        range ??= baseRange.slice();
        range[envsSlot] = environmentHeap;
      }
      const envsHeldSlot = FIELDS.envsHeld.slots[shape];
      if (envsHeldSlot !== -1 && (range ?? baseRange)[envsHeldSlot] !== this.envsHeld) {
        range ??= baseRange.slice();
        range[envsHeldSlot] = this.envsHeld;
      }
      const writtenSlot = FIELDS.written.slots[shape];
      if (writtenSlot !== -1 && (range ?? baseRange)[writtenSlot] !== this.isWritten) {
        range ??= baseRange.slice();
        range[writtenSlot] = this.isWritten;
      }
      const realmSlot = FIELDS.realmId.slots[shape];
      if (realmSlot !== -1 && (range ?? baseRange)[realmSlot] !== this.realmId) {
        range ??= baseRange.slice();
        range[realmSlot] = this.realmId;
      }
      if (this.frame !== undefined) {
        this.frameTla ??= createTuple(this.frame.map(toTla));
        const frameSlot = FIELDS.frame.slots[shape];
        if (frameSlot !== -1 && (range ?? baseRange)[frameSlot] !== this.frameTla) {
          range ??= baseRange.slice();
          range[frameSlot] = this.frameTla;
        }
      }
      if (this.isCallersRead) {
        const callersTla = getFrameTla(this.callers);
        const callersSlot = FIELDS.callers.slots[shape];
        if (callersSlot !== -1 && (range ?? baseRange)[callersSlot] !== callersTla) {
          range ??= baseRange.slice();
          range[callersSlot] = callersTla;
        }
      }
      if (this.fields.size > 0) {
        for (const [name, value] of this.fields) {
          const slot = getFieldSlots(name)[shape];
          if (slot !== -1 && (range ?? baseRange)[slot] !== value) {
            range ??= baseRange.slice();
            range[slot] = value;
          }
        }
      }
      return range === undefined ? base : setRecordFields(base, range);
    }
    let state: Value = base;
    const set = (field: Field, value: Value) => {
      if (getFieldOf(state, field) !== value) {
        state = updateFunction(state, [field.name], 0, () => value);
      }
    };
    set(FIELDS.objs, objectHeap);
    set(FIELDS.envs, environmentHeap);
    set(FIELDS.envsHeld, this.envsHeld);
    set(FIELDS.written, this.isWritten);
    set(FIELDS.realmId, this.realmId);
    if (this.frame !== undefined) {
      this.frameTla ??= createTuple(this.frame.map(toTla));
      set(FIELDS.frame, this.frameTla);
    }
    if (this.isCallersRead) set(FIELDS.callers, getFrameTla(this.callers));
    for (const [name, value] of this.fields) set(createField(name), value);
    return getFunction(state);
  }

  rebase(state: Value) {
    if (!isFunctionValue(state)) throw new TlaStepEngineFallback("a state that isn't a record");
    if (!isEmptyModel(getFieldOf(state, FIELDS.exitCode))) {
      throw new TlaStepEngineFallback("a program that exits");
    }
    this.readState(state);
    if (getFieldOf(state, FIELDS.frame) !== this.frameTla) this.frame = undefined;
    const callers = getFieldOf(state, FIELDS.callers);
    if (!this.isCallersRead || callers !== getFrameTla(this.callers)) {
      this.callers = callers;
      this.isCallersRead = true;
    }
  }

  restart(state: FunctionValue) {
    for (let index = 0; index < this.dirtyObjects.length; index++) {
      const id = this.dirtyObjects[index];
      this.objectClass[id] = undefined;
      this.isObjectDirty[id] = false;
    }
    for (let index = 0; index < this.dirtyEnvironments.length; index++) {
      const id = this.dirtyEnvironments[index];
      this.kind[id] = undefined;
      this.isEnvironmentDirty[id] = false;
    }
    this.dirtyObjects.length = 0;
    this.dirtyEnvironments.length = 0;
    this.completion = new NCompletion("normal", undefined, 0);
    this.frame = undefined;
    this.frameTla = undefined;
    this.isCallersRead = false;
    this.readState(state);
    return this;
  }

  discard() {
    this.objectClass = [];
    this.kind = [];
    this.isObjectDirty = [];
    this.objectValidEpoch = new Int32Array(0);
    this.envValidEpoch = new Int32Array(0);
    this.isEnvironmentDirty = [];
    this.objectReserved = -1;
    this.environmentReserved = -1;
    this.dirtyObjects.length = 0;
    this.dirtyEnvironments.length = 0;
    this.frame = undefined;
    this.frameTla = undefined;
    this.isCallersRead = false;
    this.realmId = getFieldOf(this.state, FIELDS.realmId);
    this.fields.clear();
  }

  private materializeHeap(
    heap: Value,
    pages: Value[],
    baseSize: number,
    size: number,
    dirty: number[],
    isObjects: boolean,
  ): Value {
    if (dirty.length === 0 && size === baseSize) return heap;
    const ids: number[] = [];
    for (let index = 0; index < dirty.length; index++) {
      const id = dirty[index];
      if (id <= size) ids.push(id);
    }
    if (size === baseSize && ids.length === 0) return heap;
    if (ids.length > 1) ids.sort((left, right) => left - right);
    const pageCount = (size + PAGE_SIZE - 1) >> PAGE_BITS;
    const out: Value[] = pages.slice(0, pageCount);
    const tail = Math.min(size, baseSize) >> PAGE_BITS;
    let cursor = 0;
    let isChanged = false;
    for (
      let index = getNextPage(-1, tail, ids, cursor);
      index < pageCount;
      index = getNextPage(index, tail, ids, cursor)
    ) {
      const first = index << PAGE_BITS;
      const length = Math.min(PAGE_SIZE, size - first);
      let page: Value | undefined = index < pages.length ? pages[index] : undefined;
      let pageLength = page === undefined ? 0 : getPageLength(page);
      if (page !== undefined && length < pageLength) {
        page = isCanonicalPage(page)
          ? truncatePage(page, length)
          : createTuple(getList(page).slice(0, length));
        pageLength = length;
      }
      const slots: number[] = [];
      const records: Value[] = [];
      while (cursor < ids.length && ids[cursor] - 1 < first + PAGE_SIZE) {
        const slot = ids[cursor] - 1 - first;
        if (slot < pageLength) {
          slots.push(slot);
          records.push(
            isObjects ? this.publishObject(ids[cursor]) : this.publishEnvironment(ids[cursor]),
          );
        }
        cursor++;
      }
      if (page !== undefined && isCanonicalPage(page)) {
        for (let slot = pageLength; slot < length; slot++) {
          slots.push(slot);
          records.push(
            isObjects
              ? this.publishObject(first + slot + 1)
              : this.publishEnvironment(first + slot + 1),
          );
        }
        if (slots.length > 0) page = writePageRecords(page, slots, records);
      } else {
        if (page !== undefined && slots.length > 0) {
          const range = getList(page).slice();
          for (let write = 0; write < slots.length; write++) range[slots[write]] = records[write];
          page = createTuple(range);
        }
        if (pageLength < length) {
          const appended: Value[] = [];
          for (let slot = pageLength; slot < length; slot++) {
            appended.push(
              isObjects
                ? this.publishObject(first + slot + 1)
                : this.publishEnvironment(first + slot + 1),
            );
          }
          page = createTuple(page === undefined ? appended : getList(page).concat(appended));
        }
      }
      if (page === undefined) throw new TlaStepEngineFallback("a page that wasn't made");
      if (page !== pages[index]) isChanged = true;
      out[index] = page;
    }
    const withSize = updateFunction(heap, ["size"], 0, () => size);
    return out.length === pages.length && !isChanged
      ? withSize
      : updateFunction(withSize, ["pages"], 0, () => createTuple(out));
  }
}

export class BudgetedNativeHeap extends NativeHeap {
  maxSize: number;

  constructor(state: FunctionValue, maxSize: number) {
    super(state);
    this.maxSize = maxSize;
  }

  override allocObject(proto: NativeValue, objectClass: string, slots: Value) {
    if (this.objectSize + this.environmentSize >= this.maxSize) {
      throw new TlaHeapBudgetError(this.maxSize);
    }
    return super.allocObject(proto, objectClass, slots);
  }

  override allocEnvironment(
    kind: string,
    outer: number,
    layout: EnvironmentLayout,
    values: Value[],
  ) {
    if (this.objectSize + this.environmentSize >= this.maxSize) {
      throw new TlaHeapBudgetError(this.maxSize);
    }
    return super.allocEnvironment(kind, outer, layout, values);
  }
}
