import type { Expression } from "./ast";
import { defineContextOperator, defineLazyOperator, getThunk, getValue } from "./builtins";
import { TlaEvaluationError, TlaModuleError } from "./errors";
import { type Context, evaluate, getStartupValue, NULL_STATE } from "./evaluate";
import { EXIT_STATUS } from "./exit-codes";
import { prettyPrint } from "./pretty-print";
import { writeStateFingerprint } from "./fingerprints";
import { FRAME_ARG_KINDS, FRAME_ARGS, type FrameArg } from "./js-tla-frames";
import { createField, FIELDS, type Field } from "./step-engine/heap";
import { STEP_ENGINE_MODE } from "./step-engine/mode";
import { permuteValue, type Images } from "./symmetry";
import {
  applyFunction,
  CanonicalPage,
  CLOCK_BITS,
  compareValues,
  createChangedFunction,
  createFunction,
  createModelValue,
  createRecord,
  createSet,
  createSortedFunction,
  createSortedSet,
  createTuple,
  EDGE_STARTS,
  ENTRY_CLASS_BITS,
  formatValue,
  getEntryContribution,
  getEntryFingerprintOf,
  getKeyPosition,
  getPageHash,
  getPageRecord,
  getSequenceElements,
  getShape,
  ensureValueHashAndFingerprint,
  getValueFingerprint,
  getValueHash,
  isCanonical,
  isCanonicalPage,
  isElementOf,
  isFunctionValue,
  isModelValue as isTlaModelValue,
  isSetValue,
  isUnfingerprintableHash,
  isWrittenSlot,
  markCanonical,
  PAGE_BITS,
  PAGE_SIZE,
  PROMISE_BITS,
  REJECTION_BITS,
  setFunctionClass,
  TextUnits,
  toFiniteFunction,
  toFiniteSet,
  type FunctionValue,
  type ModelValue,
  type Value,
  VALUE_UNSHARED,
  valuesEqual,
  WEAK_CLASS_BITS,
  WEAK_MAP_BITS,
} from "./values";

const NAMED_BUCKET = -1;
const EDGE_NODES = EDGE_STARTS + PAGE_SIZE + 1;

interface Realm {
  objects: number;
  environments: number;
  context: Context | undefined;
  isClockScan: boolean;
  foundClock: boolean;
}

const createUnkeptError = (what: string) =>
  new TlaModuleError(
    `The first argument of Assert evaluated to FALSE; the second argument was:\n${prettyPrint(formatValue(`tla-ts can't keep ${what} in a model's state yet`))}`,
    EXIT_STATUS.assertViolation,
  );

const hasSlotBit = (edges: Int32Array, bits: number, slot: number) =>
  ((edges[bits + (slot >> 5)] >>> (slot & 31)) & 1) === 1;

const setSlotBit = (edges: Int32Array, bits: number, slot: number) => {
  edges[bits + (slot >> 5)] |= 1 << (slot & 31);
};

const findFieldIndex = (domain: Value[], field: string) => {
  for (let index = 0; index < domain.length; index++) {
    if (domain[index] === field) return index;
  }
  return -1;
};

const getFieldIndex = (record: FunctionValue, field: Field) => {
  const shape = record.shape > 0 ? record.shape : getShape(record);
  return shape > 0 ? field.slots[shape] : findFieldIndex(record.domain, field.name);
};

const get = (record: Value, field: Field) => {
  if (typeof record === "object" && record.kind === "Function") {
    const shape = record.shape > 0 ? record.shape : getShape(record);
    const index = shape > 0 ? field.slots[shape] : findFieldIndex(record.domain, field.name);
    if (index !== -1) return record.range[index];
  }
  return applyFunction(record, field.name);
};

const getNumber = (record: Value, field: Field) => {
  const value = get(record, field);
  if (typeof value !== "number") throw new TlaEvaluationError(`${field.name} isn't a number`);
  return value;
};

const getString = (record: Value, field: Field) => {
  const value = get(record, field);
  if (typeof value !== "string") throw new TlaEvaluationError(`${field.name} isn't a string`);
  return value;
};

const getList = (value: Value) => {
  const elements = getSequenceElements(value);
  if (elements === undefined) throw new TlaEvaluationError("A sequence was expected");
  return elements;
};

const hasField = (record: Value, field: Field) =>
  getFieldIndex(toFiniteFunction(record), field) !== -1;

const isModelValue = (value: Value, name: string) =>
  typeof value === "object" && value.kind === "ModelValue" && value.name === name;

const isAbsentOrEmpty = (value: Value) =>
  isModelValue(value, "Absent") || isModelValue(value, "Empty");

const isRecordValue = (value: Value): value is FunctionValue =>
  typeof value === "object" && value.kind === "Function" && value.functionClass === "record";

const isPlainOf = (
  value: Value,
  functionClass: FunctionValue["functionClass"],
): value is FunctionValue =>
  typeof value === "object" &&
  value.kind === "Function" &&
  value.writtenKeys === undefined &&
  value.functionClass === functionClass;

const isEveryKept = (changed: Value[], values: Value[]) => {
  const length = changed.length;
  if (length !== values.length) return false;
  for (let index = 0; index < length; index++) {
    if (changed[index] !== values[index]) return false;
  }
  return true;
};

const mapRange = (value: Value, change: (inner: Value, key: Value) => Value): FunctionValue => {
  const functionValue = toFiniteFunction(value);
  let range: Value[] | undefined;
  for (let index = 0; index < functionValue.range.length; index++) {
    const changed = change(functionValue.range[index], functionValue.domain[index]);
    if (changed === functionValue.range[index]) continue;
    range ??= functionValue.range.slice();
    range[index] = changed;
  }
  return range === undefined && functionValue.writtenKeys === undefined
    ? functionValue
    : createChangedFunction(functionValue, range ?? functionValue.range.slice());
};

const toTuple = (list: Value, elements: Value[]) =>
  isPlainOf(list, "tuple") && isEveryKept(elements, list.range) ? list : createTuple(elements);

const mapTuple = (list: Value, change: (inner: Value, index: number) => Value) => {
  const elements = getList(list);
  let changed: Value[] | undefined;
  for (let index = 0; index < elements.length; index++) {
    const inner = change(elements[index], index);
    if (inner === elements[index]) continue;
    changed ??= elements.slice();
    changed[index] = inner;
  }
  return changed === undefined && isPlainOf(list, "tuple")
    ? list
    : createTuple(changed ?? elements.slice());
};

const toRecord = (record: Value, fields: [string, Value][]) =>
  isPlainOf(record, "record") &&
  record.domain.length === fields.length &&
  fields.every((field) => {
    const index = findFieldIndex(record.domain, field[0]);
    return index !== -1 && record.range[index] === field[1];
  })
    ? record
    : createRecord(fields);

const TRACE_FIELD = createField("trace");

type FieldChange = readonly [Field, (inner: Value, record: Value) => Value];

const exceptField1 = (
  record: Value,
  field: Field,
  change: (inner: Value, record: Value) => Value,
) => {
  const functionValue = toFiniteFunction(record);
  const shape = functionValue.shape > 0 ? functionValue.shape : getShape(functionValue);
  const index = shape > 0 ? field.slots[shape] : findFieldIndex(functionValue.domain, field.name);
  if (index === -1) {
    return functionValue.writtenKeys === undefined
      ? functionValue
      : createChangedFunction(functionValue, functionValue.range.slice());
  }
  const previous = functionValue.range[index];
  const changed = change(previous, record);
  if (changed === previous && functionValue.writtenKeys === undefined) return functionValue;
  const range = functionValue.range.slice();
  range[index] = changed;
  return createChangedFunction(functionValue, range);
};

const exceptByFields = (record: Value, changes: readonly FieldChange[]) => {
  const functionValue = toFiniteFunction(record);
  const shape = functionValue.shape > 0 ? functionValue.shape : getShape(functionValue);
  const domain = functionValue.domain;
  const origRange = functionValue.range;
  let range: Value[] | undefined;
  for (let i = 0; i < changes.length; i++) {
    const entry = changes[i];
    const field = entry[0];
    const index = shape > 0 ? field.slots[shape] : findFieldIndex(domain, field.name);
    if (index === -1) continue;
    const previous = origRange[index];
    const changed = entry[1](previous, record);
    if (changed === previous) continue;
    range ??= origRange.slice();
    range[index] = changed;
  }
  return range === undefined && functionValue.writtenKeys === undefined
    ? functionValue
    : createChangedFunction(functionValue, range ?? origRange.slice());
};

const except = (record: Value, changes: Record<string, (inner: Value, record: Value) => Value>) => {
  const functionValue = toFiniteFunction(record);
  let range: Value[] | undefined;
  for (const key in changes) {
    const index = findFieldIndex(functionValue.domain, key);
    if (index === -1) continue;
    const changed = changes[key](functionValue.range[index], record);
    if (changed === functionValue.range[index]) continue;
    range ??= functionValue.range.slice();
    range[index] = changed;
  }
  return range === undefined && functionValue.writtenKeys === undefined
    ? functionValue
    : createChangedFunction(functionValue, range ?? functionValue.range.slice());
};

const createHeapReader = (heap: Value) => {
  const pages = getList(get(heap, FIELDS.pages));
  const pageRecords: Value[][] = [];
  return (index: number) => {
    const zeroBased = index - 1;
    const position = zeroBased >> PAGE_BITS;
    const slot = zeroBased & (PAGE_SIZE - 1);
    const page = pages[position];
    if (isCanonicalPage(page)) return getPageRecord(page, slot);
    pageRecords[position] ??= getList(page);
    return pageRecords[position][slot];
  };
};

const createHeap = (before: Value, size: number, pages: Value[]) =>
  toRecord(before, [
    ["size", size],
    ["pages", toTuple(get(before, FIELDS.pages), pages)],
  ]);

const renameRef = (value: Value, number: number) => {
  if (!isPlainOf(value, "record") || value.domain.length !== 2) {
    return createRecord([
      ["type", "object"],
      ["id", number],
    ]);
  }
  const position = getFieldIndex(value, FIELDS.id);
  if (value.range[position] === number) return value;
  const range = value.range.slice();
  range[position] = number;
  return createChangedFunction(value, range);
};

const ID_HASH = getValueHash("id");
const ID_FINGERPRINT = getValueFingerprint("id");

const getRefBase = (value: Value) => {
  const renamed = toFiniteFunction(
    isPlainOf(value, "record") && value.domain.length === 2 ? value : renameRef(value, 0),
  );
  const id = renamed.range[getFieldIndex(renamed, FIELDS.id)];
  return {
    hash: (getValueHash(renamed) - getEntryContribution(ID_HASH, getValueHash(id))) | 0,
    fingerprint:
      (getValueFingerprint(renamed) -
        getEntryFingerprintOf(ID_FINGERPRINT, getValueFingerprint(id))) |
      0,
  };
};

const OBJECT_REF_BASE = getRefBase(
  createRecord([
    ["type", "object"],
    ["id", 0],
  ]),
);
const OBJECT_REF_BASE_HASH = OBJECT_REF_BASE.hash;
const OBJECT_REF_BASE_FINGERPRINT = OBJECT_REF_BASE.fingerprint;

const getCommonSteps = (
  located: readonly number[] | Int32Array,
  previousAt: number,
  offset: number,
) => {
  if (previousAt === -1) return 0;
  const limit = Math.min(located[previousAt + 1], located[offset + 1]) - 1;
  let common = 0;
  while (common < limit && located[previousAt + 2 + common] === located[offset + 2 + common])
    common++;
  return common;
};

const PLAN_LEVEL = 6;
const PLAN_LEAF = 8;

const PLAN_HOLDERS: FunctionValue[] = [];

const PLAN_HASH_TABLE_SIZE = 4096;

const finalizePlanHash = (hash: number) => {
  const first = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35);
  return second ^ (second >>> 16);
};

const finalizePlanFp = (hash: number) => {
  const first = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  const second = Math.imul(first ^ (first >>> 12), 0x297a2d39);
  return second ^ (second >>> 15);
};

const PLAN_NUM_HASH = Int32Array.from({ length: PLAN_HASH_TABLE_SIZE }, (_unused, n) =>
  finalizePlanHash(n ^ 0x5bd1e995),
);
const PLAN_NUM_FP = Int32Array.from({ length: PLAN_HASH_TABLE_SIZE }, (_unused, n) =>
  finalizePlanFp(n ^ 0x68e31da4),
);
const PLAN_ID_HASH_MUL = Math.imul(ID_HASH, 0x27d4eb2d);
const PLAN_ID_FP_MUL = Math.imul(ID_FINGERPRINT, 0x165667b1);
const PLAN_OBJ_ID_HASH = Int32Array.from({ length: PLAN_HASH_TABLE_SIZE }, (_unused, n) =>
  finalizePlanHash((PLAN_ID_HASH_MUL + PLAN_NUM_HASH[n]) | 0),
);
const PLAN_OBJ_ID_FP = Int32Array.from({ length: PLAN_HASH_TABLE_SIZE }, (_unused, n) =>
  finalizePlanFp((PLAN_ID_FP_MUL + PLAN_NUM_FP[n]) | 0),
);

export const createSlotPlan = (
  source: Value,
  hash: number,
  located: readonly number[] | Int32Array,
) => {
  let size = 2;
  for (
    let offset = 0, previousAt = -1;
    offset < located.length;
    offset += 2 + located[offset + 1]
  ) {
    size +=
      3 +
      PLAN_LEAF +
      PLAN_LEVEL * (located[offset + 1] - 1 - getCommonSteps(located, previousAt, offset));
    previousAt = offset;
  }
  const plan = new Int32Array(size);
  plan[0] = hash;
  plan[1] = getValueFingerprint(source);
  let planAt = 2;
  if (located.length > 0) PLAN_HOLDERS[0] = toFiniteFunction(source);
  for (
    let offset = 0, previousAt = -1;
    offset < located.length;
    offset += 2 + located[offset + 1]
  ) {
    const depth = located[offset + 1] - 1;
    const common = getCommonSteps(located, previousAt, offset);
    plan[planAt++] = located[offset];
    plan[planAt++] = previousAt === -1 ? 0 : located[previousAt + 1] - 1 - common;
    plan[planAt++] = depth - common;
    let holder = PLAN_HOLDERS[common];
    for (let level = common; level < depth; level++) {
      const position = located[offset + 2 + level] >> 1;
      const inner = holder.range[position];
      const key = holder.domain[position];
      const keyHash = ensureValueHashAndFingerprint(key);
      const valueHash = ensureValueHashAndFingerprint(inner);
      const keyFingerprint = getValueFingerprint(key);
      const valueFingerprint = getValueFingerprint(inner);
      const keyHashMul = Math.imul(keyHash, 0x27d4eb2d);
      const keyFpMul = Math.imul(keyFingerprint, 0x165667b1);
      plan[planAt++] = keyHashMul;
      plan[planAt++] = valueHash;
      plan[planAt++] = finalizePlanHash((keyHashMul + valueHash) | 0);
      plan[planAt++] = keyFpMul;
      plan[planAt++] = valueFingerprint;
      plan[planAt++] = finalizePlanFp((keyFpMul + valueFingerprint) | 0);
      holder = toFiniteFunction(inner);
      PLAN_HOLDERS[level + 1] = holder;
    }
    const position = located[offset + 2 + depth] >> 1;
    const key = holder.domain[position];
    const leaf = holder.range[position];
    const keyHash = ensureValueHashAndFingerprint(key);
    const valueHash = ensureValueHashAndFingerprint(leaf);
    const keyFingerprint = getValueFingerprint(key);
    const valueFingerprint = getValueFingerprint(leaf);
    let baseHash = 0;
    let baseFingerprint = 0;
    if (typeof leaf === "object") {
      if (
        isPlainOf(leaf, "record") &&
        leaf.domain.length === 2 &&
        get(leaf, FIELDS.type) === "object"
      ) {
        baseHash = OBJECT_REF_BASE_HASH;
        baseFingerprint = OBJECT_REF_BASE_FINGERPRINT;
      } else {
        const base = getRefBase(leaf);
        baseHash = base.hash;
        baseFingerprint = base.fingerprint;
      }
    }
    const keyHashMul = Math.imul(keyHash, 0x27d4eb2d);
    const keyFpMul = Math.imul(keyFingerprint, 0x165667b1);
    plan[planAt++] = keyHashMul;
    plan[planAt++] = valueHash;
    plan[planAt++] = finalizePlanHash((keyHashMul + valueHash) | 0);
    plan[planAt++] = baseHash;
    plan[planAt++] = keyFpMul;
    plan[planAt++] = valueFingerprint;
    plan[planAt++] = finalizePlanFp((keyFpMul + valueFingerprint) | 0);
    plan[planAt++] = baseFingerprint;
    previousAt = offset;
  }
  return plan;
};

interface PlanLevels {
  planOffs: Int32Array;
  hValues: Int32Array;
  fValues: Int32Array;
  lastHash: number;
  lastFingerprint: number;
}

const SHARED_PLAN_LEVELS: PlanLevels = {
  planOffs: new Int32Array(64),
  hValues: new Int32Array(64),
  fValues: new Int32Array(64),
  lastHash: 0,
  lastFingerprint: 0,
};

const growPlanLevels = (levels: PlanLevels, needed: number): void => {
  let cap = levels.hValues.length;
  while (cap <= needed) cap *= 2;
  const nextOffs = new Int32Array(cap);
  nextOffs.set(levels.planOffs);
  levels.planOffs = nextOffs;
  const nextH = new Int32Array(cap);
  nextH.set(levels.hValues);
  levels.hValues = nextH;
  const nextF = new Int32Array(cap);
  nextF.set(levels.fValues);
  levels.fValues = nextF;
};

export const createPlanLevels = (): PlanLevels => SHARED_PLAN_LEVELS;

const computeMadeKeys = (
  levels: PlanLevels,
  renamedEdges: Int32Array,
  first: number,
  plan: Int32Array,
): void => {
  const planLen = plan.length;
  let planOffs = levels.planOffs;
  let hValues = levels.hValues;
  let fValues = levels.fValues;
  let cap = hValues.length;
  hValues[0] = plan[0];
  fValues[0] = plan[1];
  let open = 0;
  for (let offset = 2; offset < planLen;) {
    const target = renamedEdges[first + plan[offset]];
    for (let left = plan[offset + 1]; left > 0; left--, open--) {
      const pOff = planOffs[open];
      const hv = hValues[open];
      if (hv !== plan[pOff + 1]) {
        const mh = (plan[pOff] + hv) | 0;
        const a = Math.imul(mh ^ (mh >>> 16), 0x85ebca6b);
        const b = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
        hValues[open - 1] = (hValues[open - 1] - plan[pOff + 2] + (b ^ (b >>> 16))) | 0;
      }
      const fv = fValues[open];
      if (fv !== plan[pOff + 4]) {
        const mf = (plan[pOff + 3] + fv) | 0;
        const a = Math.imul(mf ^ (mf >>> 15), 0x2c1b3c6d);
        const b = Math.imul(a ^ (a >>> 12), 0x297a2d39);
        fValues[open - 1] = (fValues[open - 1] - plan[pOff + 5] + (b ^ (b >>> 15))) | 0;
      }
    }
    const entered = plan[offset + 2];
    offset += 3;
    if (open + entered >= cap) {
      growPlanLevels(levels, open + entered);
      planOffs = levels.planOffs;
      hValues = levels.hValues;
      fValues = levels.fValues;
      cap = hValues.length;
    }
    for (let index = 0; index < entered; index++, offset += PLAN_LEVEL) {
      open++;
      planOffs[open] = offset;
      hValues[open] = plan[offset + 1];
      fValues[open] = plan[offset + 4];
    }
    const hLeaf = offset;
    const fLeaf = offset + 4;
    offset += PLAN_LEAF;
    if (target > 0) {
      let hId: number;
      let fId: number;
      if (target < PLAN_HASH_TABLE_SIZE) {
        hId = PLAN_OBJ_ID_HASH[target];
        fId = PLAN_OBJ_ID_FP[target];
      } else {
        const hNum = finalizePlanHash(target ^ 0x5bd1e995);
        hId = finalizePlanHash((PLAN_ID_HASH_MUL + hNum) | 0);
        const fNum = finalizePlanFp(target ^ 0x68e31da4);
        fId = finalizePlanFp((PLAN_ID_FP_MUL + fNum) | 0);
      }
      const hNext = (plan[hLeaf + 3] + hId) | 0;
      if (hNext !== plan[hLeaf + 1]) {
        const mh = (plan[hLeaf] + hNext) | 0;
        const a = Math.imul(mh ^ (mh >>> 16), 0x85ebca6b);
        const b = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
        hValues[open] = (hValues[open] - plan[hLeaf + 2] + (b ^ (b >>> 16))) | 0;
      }
      const fNext = (plan[fLeaf + 3] + fId) | 0;
      if (fNext !== plan[fLeaf + 1]) {
        const mf = (plan[fLeaf] + fNext) | 0;
        const a = Math.imul(mf ^ (mf >>> 15), 0x2c1b3c6d);
        const b = Math.imul(a ^ (a >>> 12), 0x297a2d39);
        fValues[open] = (fValues[open] - plan[fLeaf + 2] + (b ^ (b >>> 15))) | 0;
      }
    } else {
      const num = -target;
      const hNext =
        num < PLAN_HASH_TABLE_SIZE ? PLAN_NUM_HASH[num] : finalizePlanHash(num ^ 0x5bd1e995);
      if (hNext !== plan[hLeaf + 1]) {
        const mh = (plan[hLeaf] + hNext) | 0;
        const a = Math.imul(mh ^ (mh >>> 16), 0x85ebca6b);
        const b = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
        hValues[open] = (hValues[open] - plan[hLeaf + 2] + (b ^ (b >>> 16))) | 0;
      }
      const fNext =
        num < PLAN_HASH_TABLE_SIZE ? PLAN_NUM_FP[num] : finalizePlanFp(num ^ 0x68e31da4);
      if (fNext !== plan[fLeaf + 1]) {
        const mf = (plan[fLeaf] + fNext) | 0;
        const a = Math.imul(mf ^ (mf >>> 15), 0x2c1b3c6d);
        const b = Math.imul(a ^ (a >>> 12), 0x297a2d39);
        fValues[open] = (fValues[open] - plan[fLeaf + 2] + (b ^ (b >>> 15))) | 0;
      }
    }
  }
  for (; open > 0; open--) {
    const pOff = planOffs[open];
    const hv = hValues[open];
    if (hv !== plan[pOff + 1]) {
      const mh = (plan[pOff] + hv) | 0;
      const a = Math.imul(mh ^ (mh >>> 16), 0x85ebca6b);
      const b = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
      hValues[open - 1] = (hValues[open - 1] - plan[pOff + 2] + (b ^ (b >>> 16))) | 0;
    }
    const fv = fValues[open];
    if (fv !== plan[pOff + 4]) {
      const mf = (plan[pOff + 3] + fv) | 0;
      const a = Math.imul(mf ^ (mf >>> 15), 0x2c1b3c6d);
      const b = Math.imul(a ^ (a >>> 12), 0x297a2d39);
      fValues[open - 1] = (fValues[open - 1] - plan[pOff + 5] + (b ^ (b >>> 15))) | 0;
    }
  }
  levels.lastHash = hValues[0];
  levels.lastFingerprint = fValues[0];
};

export const getMadeKey = (
  levels: PlanLevels,
  renamedEdges: Int32Array,
  first: number,
  plan: Int32Array,
  part: 0 | 1,
) => {
  computeMadeKeys(levels, renamedEdges, first, plan);
  return part === 0 ? levels.lastHash : levels.lastFingerprint;
};

const MAKE_OPEN_SOURCES: (FunctionValue | undefined)[] = [];
const MAKE_OPEN_RANGES: (Value[] | undefined)[] = [];
const MAKE_OPEN_STEPS: number[] = [];
const MAKE_OPEN_KINDS: number[] = [];

export const makeRecord = (page: CanonicalPage, slot: number): Value => {
  const source = page.sources[slot];
  const located = page.locations[slot];
  if (located === undefined) return source;
  const start = page.edges[EDGE_STARTS + slot];
  const root = toFiniteFunction(source);
  MAKE_OPEN_SOURCES[0] = root;
  const rootRange = root.range.slice();
  MAKE_OPEN_RANGES[0] = rootRange;
  MAKE_OPEN_KINDS[0] = 0;
  let open = 0;
  let maxOpen = 0;
  const closeLevel = (level: number) => {
    const inner = MAKE_OPEN_SOURCES[level] as FunctionValue;
    const range = MAKE_OPEN_RANGES[level] as Value[];
    if (isEveryKept(range, inner.range)) return;
    (MAKE_OPEN_RANGES[level - 1] as Value[])[MAKE_OPEN_STEPS[level - 1] >> 1] =
      MAKE_OPEN_KINDS[level] === 1 ? createTuple(range) : createChangedFunction(inner, range);
  };
  for (let offset = 0; offset < located.length; offset += 2 + located[offset + 1]) {
    const target = page.edges[start + located[offset]];
    const depth = located[offset + 1] - 1;
    let common = 0;
    while (
      common < open &&
      common < depth &&
      MAKE_OPEN_STEPS[common] === located[offset + 2 + common]
    ) {
      common++;
    }
    for (; open > common; open--) closeLevel(open);
    for (; open < depth; open++) {
      const step = located[offset + 2 + open];
      const inner = toFiniteFunction((MAKE_OPEN_RANGES[open] as Value[])[step >> 1]);
      MAKE_OPEN_STEPS[open] = step;
      const next = open + 1;
      MAKE_OPEN_SOURCES[next] = inner;
      MAKE_OPEN_RANGES[next] = inner.range.slice();
      MAKE_OPEN_KINDS[next] = located[offset + 3 + open] & 1;
      if (next > maxOpen) maxOpen = next;
    }
    const range = MAKE_OPEN_RANGES[open] as Value[];
    const position = located[offset + 2 + depth] >> 1;
    range[position] = target > 0 ? renameRef(range[position], target) : -target;
  }
  for (; open > 0; open--) closeLevel(open);
  for (let level = 0; level <= maxOpen; level++) {
    MAKE_OPEN_SOURCES[level] = undefined;
    MAKE_OPEN_RANGES[level] = undefined;
  }
  return isEveryKept(rootRange, root.range)
    ? source
    : markCanonical(createChangedFunction(root, rootRange));
};

const getFingerprintOf = (value: Value, hash: number) =>
  isUnfingerprintableHash(hash) ? 0 : getValueFingerprint(value);

interface Slots {
  records: (Value | undefined)[];
  sources: Value[];
  plans: (Int32Array | undefined)[];
  hashes: Int32Array;
  fingerprints: Int32Array;
  isInPlace: Uint8Array;
  count: number;
}

const createSlots = (size: number): Slots => ({
  // eslint-disable-next-line unicorn/no-new-array
  records: new Array<Value | undefined>(size),
  // eslint-disable-next-line unicorn/no-new-array
  sources: new Array<Value>(size),
  // eslint-disable-next-line unicorn/no-new-array
  plans: new Array<Int32Array | undefined>(size),
  hashes: new Int32Array(size),
  fingerprints: new Int32Array(size),
  isInPlace: new Uint8Array(size),
  count: 0,
});

const pushSlot = (
  slots: Slots,
  record: Value | undefined,
  source: Value,
  plan: Int32Array | undefined,
  hash: number,
  fingerprint: number,
  isInPlace: boolean,
) => {
  const offset = slots.count++;
  slots.hashes[offset] = hash;
  slots.fingerprints[offset] = fingerprint;
  slots.isInPlace[offset] = isInPlace ? 1 : 0;
  slots.records[offset] = record;
  slots.sources[offset] = source;
  slots.plans[offset] = plan;
};

const keepSlots = (slots: Slots, page: CanonicalPage, first: number, end: number) => {
  for (let slot = first; slot < end; slot++) {
    slots.hashes[slot] = page.hashes[slot];
    slots.fingerprints[slot] = page.fingerprints[slot];
    slots.isInPlace[slot] = 1;
    slots.records[slot] = page.records[slot];
    slots.sources[slot] = page.sources[slot];
    slots.plans[slot] = page.plans[slot];
  }
  slots.count = end;
};

const WEAK_CLASSES = new Set(["weakMap", "weakSet", "weakRef", "mapIterator", "setIterator"]);

const ENTRY_CLASSES = new Set(["map", "set"]);

const setClassBits = (edges: Int32Array, source: Value, slot: number) => {
  const objectClass = getString(source, FIELDS.class);
  if (objectClass === "promise") {
    setSlotBit(edges, PROMISE_BITS, slot);
    const promise = get(source, FIELDS.slots);
    if (get(promise, FIELDS.state) === "rejected" && get(promise, FIELDS.isHandled) !== true) {
      setSlotBit(edges, REJECTION_BITS, slot);
    }
  }
  if (WEAK_CLASSES.has(objectClass)) setSlotBit(edges, WEAK_CLASS_BITS, slot);
  if (ENTRY_CLASSES.has(objectClass)) setSlotBit(edges, ENTRY_CLASS_BITS, slot);
};

const copySingleBitRange = (
  edges: Int32Array,
  from: Int32Array,
  bits: number,
  first: number,
  end: number,
) => {
  const firstWord = first >> 5;
  const lastWord = (end - 1) >> 5;
  for (let word = firstWord; word <= lastWord; word++) {
    const low = word === firstWord ? first & 31 : 0;
    const high = word === lastWord ? (end - 1) & 31 : 31;
    edges[bits + word] |= from[bits + word] & ((-1 >>> (31 - high + low)) << low);
  }
};

const copySlotBits = (edges: Int32Array, from: Int32Array, first: number, end: number) => {
  const firstWord = first >> 5;
  const lastWord = (end - 1) >> 5;
  for (let bits = PROMISE_BITS; bits < EDGE_STARTS; bits += PAGE_SIZE / 32) {
    for (let word = firstWord; word <= lastWord; word++) {
      const low = word === firstWord ? first & 31 : 0;
      const high = word === lastWord ? (end - 1) & 31 : 31;
      edges[bits + word] |= from[bits + word] & ((-1 >>> (31 - high + low)) << low);
    }
  }
};

interface Path {
  steps: number[];
  located: number[] | undefined;
}

const EMPTY_LOCATED: number[] = [];
let sortStartsScratch = new Int32Array(64);

const compareSteps = (located: number[], left: number, right: number) => {
  const leftLen = located[left + 1];
  const rightLen = located[right + 1];
  const minLen = leftLen < rightLen ? leftLen : rightLen;
  if (minLen > 0) {
    const d0 = located[left + 2] - located[right + 2];
    if (d0 !== 0) return d0;
    for (let index = 1; index < minLen; index++) {
      const difference = located[left + 2 + index] - located[right + 2 + index];
      if (difference !== 0) return difference;
    }
  }
  return leftLen - rightLen;
};

const sortLocated = (located: number[]) => {
  const len = located.length;
  if (len === 0) return EMPTY_LOCATED;
  const firstStep = 2 + located[1];
  if (firstStep === len) return located.slice();
  let isSorted = true;
  let previous = 0;
  let count = 1;
  for (let offset = firstStep; offset < len; offset += 2 + located[offset + 1]) {
    if (isSorted && compareSteps(located, previous, offset) > 0) isSorted = false;
    previous = offset;
    count++;
  }
  if (isSorted) return located.slice();
  if (count > sortStartsScratch.length) {
    let nextCap = sortStartsScratch.length * 2;
    while (nextCap < count) nextCap *= 2;
    sortStartsScratch = new Int32Array(nextCap);
  }
  const starts = sortStartsScratch;
  let idx = 0;
  for (let offset = 0; offset < len; offset += 2 + located[offset + 1]) {
    starts[idx++] = offset;
  }
  if (count <= 32) {
    for (let i = 1; i < count; i++) {
      const key = starts[i];
      let j = i - 1;
      while (j >= 0 && compareSteps(located, starts[j], key) > 0) {
        starts[j + 1] = starts[j];
        j--;
      }
      starts[j + 1] = key;
    }
  } else {
    const sub = starts.subarray(0, count);
    sub.sort((left, right) => compareSteps(located, left, right));
  }
  // eslint-disable-next-line unicorn/no-new-array
  const sorted = new Array<number>(len);
  let sortedAt = 0;
  for (let i = 0; i < count; i++) {
    const start = starts[i];
    const end = start + 2 + located[start + 1];
    for (let index = start; index < end; index++) {
      sorted[sortedAt++] = located[index];
    }
  }
  return sorted;
};

let cachedTypedShape = -1;
let cachedTypedTypeIdx = -1;
let cachedTypeOnlyShape = -1;
let cachedObjRefShape = -1;
let cachedObjRefTypeIdx = -1;
let cachedObjRefIdIdx = -1;
let cachedDescShape = -1;
let cachedDescValIdx = -1;
let cachedDescGetIdx = -1;
let cachedDescSetIdx = -1;

const pushRef = (node: number, refs: number[], path: Path) => {
  if (path.located !== undefined) {
    path.located.push(refs.length, path.steps.length);
    for (let index = 0; index < path.steps.length; index++) path.located.push(path.steps[index]);
  }
  refs.push(node);
};

const objectRef = (value: Value, realm: Realm, refs: number[], path: Path) => {
  if (typeof value === "object" && value.kind === "Function") {
    const shape = value.shape > 0 ? value.shape : getShape(value);
    if (shape > 0) {
      if (shape === cachedTypedShape || shape === cachedTypeOnlyShape) return;
      if (shape === cachedObjRefShape) {
        const range = value.range;
        if (range[cachedObjRefTypeIdx] === "object") {
          const id = range[cachedObjRefIdIdx];
          if (typeof id !== "number") throw new TlaEvaluationError("id isn't a number");
          if (id > realm.objects) pushRef(id, refs, path);
        }
        return;
      }
    }
    const typeSlot = shape > 0 ? FIELDS.type.slots[shape] : findFieldIndex(value.domain, "type");
    if (typeSlot >= 0) {
      const range = value.range;
      const typeVal = range[typeSlot];
      if (typeVal === "object") {
        const idSlot = shape > 0 ? FIELDS.id.slots[shape] : findFieldIndex(value.domain, "id");
        if (shape > 0 && idSlot >= 0 && range.length === 2) {
          cachedObjRefShape = shape;
          cachedObjRefTypeIdx = typeSlot;
          cachedObjRefIdIdx = idSlot;
        }
        const id = idSlot >= 0 ? range[idSlot] : getNumber(value, FIELDS.id);
        if (typeof id !== "number") throw new TlaEvaluationError("id isn't a number");
        if (id > realm.objects) pushRef(id, refs, path);
        return;
      }
      if (typeof typeVal === "string") {
        if (range.length === 1 && shape > 0) {
          cachedTypeOnlyShape = shape;
          return;
        }
        if (range.length === 2 && shape > 0 && FIELDS.value.slots[shape] >= 0) {
          cachedTypedShape = shape;
          cachedTypedTypeIdx = typeSlot;
          return;
        }
        if (range.length >= 3) {
          const hostSlot =
            shape > 0 ? FIELDS.host.slots[shape] : findFieldIndex(value.domain, "host");
          if (hostSlot >= 0 && range[hostSlot] === "clock") {
            const positive = getNumber(value, FIELDS.p);
            const negative = getNumber(value, FIELDS.n);
            if (positive !== 0 || negative !== 0) {
              realm.foundClock = true;
              if (realm.isClockScan) {
                if (positive !== 0) pushRef(positive, refs, path);
                if (negative !== 0) pushRef(negative, refs, path);
              }
            }
          }
        }
        return;
      }
    }
  }
  if (getString(value, FIELDS.type) === "object") {
    const id = getNumber(value, FIELDS.id);
    if (id > realm.objects) pushRef(id, refs, path);
  } else if (
    typeof value === "object" &&
    value.kind === "Function" &&
    value.domain.length >= 3 &&
    hasField(value, FIELDS.host) &&
    get(value, FIELDS.host) === "clock"
  ) {
    const positive = getNumber(value, FIELDS.p);
    const negative = getNumber(value, FIELDS.n);
    if (positive !== 0 || negative !== 0) {
      realm.foundClock = true;
      if (realm.isClockScan) {
        if (positive !== 0) pushRef(positive, refs, path);
        if (negative !== 0) pushRef(negative, refs, path);
      }
    }
  }
};

const maybeRef = (value: Value, realm: Realm, refs: number[], path: Path) => {
  if (typeof value === "object" && value.kind === "ModelValue") {
    if (value.name === "Absent" || value.name === "Empty") return;
  }
  objectRef(value, realm, refs, path);
};

const environmentRef = (environment: Value, realm: Realm, refs: number[], path: Path) => {
  if (typeof environment !== "number")
    throw new TlaEvaluationError("An environment isn't a number");
  if (environment > realm.environments) pushRef(-environment, refs, path);
};

type Refs = (value: Value, realm: Realm, refs: number[], path: Path) => void;

const fieldRefs = (
  record: Value,
  field: Field,
  realm: Realm,
  refs: number[],
  path: Path,
  getRefs: Refs,
) => {
  if (typeof record === "object" && record.kind === "Function") {
    const shape = record.shape > 0 ? record.shape : getShape(record);
    const index = shape > 0 ? field.slots[shape] : findFieldIndex(record.domain, field.name);
    if (index !== -1) {
      const value = record.range[index];
      if (path.located !== undefined) {
        path.steps.push(index * 2);
        getRefs(value, realm, refs, path);
        path.steps.pop();
      } else {
        getRefs(value, realm, refs, path);
      }
      return;
    }
  }
  const value = get(record, field);
  if (path.located !== undefined) {
    path.steps.push(getFieldIndex(toFiniteFunction(record), field) * 2);
    getRefs(value, realm, refs, path);
    path.steps.pop();
  } else {
    getRefs(value, realm, refs, path);
  }
};

const tupleRefs = (list: Value, realm: Realm, refs: number[], path: Path, getRefs: Refs) => {
  const elements = getList(list);
  if (path.located !== undefined) {
    for (let index = 0; index < elements.length; index++) {
      path.steps.push(index * 2 + 1);
      getRefs(elements[index], realm, refs, path);
      path.steps.pop();
    }
  } else {
    for (let index = 0; index < elements.length; index++) {
      getRefs(elements[index], realm, refs, path);
    }
  }
};

const valueRefs = (list: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(list, realm, refs, path, maybeRef);

const elementRefs = (element: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(element, FIELDS.value, realm, refs, path, maybeRef);
  fieldRefs(element, FIELDS.get, realm, refs, path, maybeRef);
  fieldRefs(element, FIELDS.set, realm, refs, path, maybeRef);
  if (!hasField(element, FIELDS.init)) return;
  if (
    getList(get(element, FIELDS.decorators)).length > 0 ||
    !isModelValue(get(element, FIELDS.extra), "Empty")
  ) {
    throw createUnkeptError("a decorated class element");
  }
  fieldRefs(element, FIELDS.init, realm, refs, path, maybeRef);
  fieldRefs(element, FIELDS.initializers, realm, refs, path, valueRefs);
};

const elementListRefs = (list: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(list, realm, refs, path, elementRefs);

const PLAIN_CLASSES = new Set([
  "ordinary",
  "array",
  "error",
  "boolean",
  "number",
  "string",
  "date",
  "bigint",
  "symbol",
  "namespace",
  "regexp",
  "arrayBuffer",
]);

const VIEW_CLASSES = new Set(["typedArray", "dataView"]);

const INTL_CLASSES = new Set([
  "intlCollator",
  "intlDateTimeFormat",
  "intlDisplayNames",
  "intlDurationFormat",
  "intlListFormat",
  "intlLocale",
  "intlNumberFormat",
  "intlPluralRules",
  "intlRelativeTimeFormat",
  "intlSegmenter",
  "intlSegments",
  "intlSegmentIterator",
]);

const INTL_SLOTS = [FIELDS.boundFormat, FIELDS.boundCompare, FIELDS.segmenter];

const OBJECT_DATA_BUILTINS = new Set([
  "Promise resolveFunction",
  "Promise rejectFunction",
  "Promise capabilityExecutor",
  "Promise valueThunk",
  "Promise thrower",
  "Proxy revoke",
  "Array fromAsyncFulfilled",
  "Array fromAsyncRejected",
  "AsyncGenerator returnFulfilled",
  "AsyncGenerator returnRejected",
  "Module messageEventGet",
  "Module createTask",
  "Module hostGlobal",
  "Module hrtimeGet",
  "Module textEncoderGet",
  "Module bufferGet",
  "Module bufferFrom",
  "Module bufferInstanceGet",
  "Module performanceNow",
  "Module replaceableGet",
  "Module replaceableSet",
  "Module messageChannelConstruct",
  "Module messagePortGet",
  "Intl DateTimeFormat.boundFormat",
  "Intl NumberFormat.boundFormat",
  "Intl Collator.boundCompare",
  "Module getBuiltinModule",
]);

const COMBINATOR_ELEMENT_BUILTINS = new Set([
  "Promise allResolve",
  "Promise allSettledResolve",
  "Promise allSettledReject",
  "Promise anyReject",
  "Promise allKeyedResolve",
  "Promise allSettledKeyedResolve",
  "Promise allSettledKeyedReject",
]);

const FINALLY_BUILTINS = new Set(["Promise thenFinally", "Promise catchFinally"]);

const ASYNC_RESOURCE_BUILTINS = new Set(["Module asyncResource", "Module asyncResourceGet"]);

const NAMED_BUILTINS = new Set([
  "Module hostStop",
  "Module hostMethodGet",
  "Module hostQuietConstructor",
  "Module require",
  "Module streamGet",
  "RegExp constructor",
  "Module domGet",
  "Module domSet",
  "Module domHas",
  "Module domExceptionGet",
  "AsyncFromSync unwrap",
]);

const FROM_ASYNC_VALUE_SLOTS = [
  FIELDS.promise,
  FIELDS.mapper,
  FIELDS.thisArg,
  FIELDS.awaited,
  FIELDS.value,
  FIELDS.mapped,
  FIELDS.error,
  FIELDS.a,
  FIELDS.iterator,
  FIELDS.next,
  FIELDS.arrayLike,
  FIELDS.onFulfilled,
  FIELDS.onRejected,
];

const INITIAL_NAME_FIELD = createField("initialName");
const BUILTIN_SLOT_FIELDS: readonly Field[] = [
  FIELDS.constructor,
  FIELDS.data,
  FIELDS.id,
  INITIAL_NAME_FIELD,
  FIELDS.realm,
];
const DEFAULT_CONSTRUCTOR_SLOT_FIELDS: readonly Field[] = [
  ...BUILTIN_SLOT_FIELDS,
  FIELDS.ctorKind,
  FIELDS.fields,
  FIELDS.initializers,
  FIELDS.privateMethods,
  FIELDS.sourceText,
];

const hasExactFields = (record: Value, fields: readonly Field[]): boolean => {
  const fn = toFiniteFunction(record);
  const length = fields.length;
  if (fn.domain.length !== length) return false;
  const shape = fn.shape > 0 ? fn.shape : getShape(fn);
  if (shape > 0) {
    for (let index = 0; index < length; index++) {
      if (fields[index].slots[shape] === -1) return false;
    }
    return true;
  }
  for (let index = 0; index < length; index++) {
    if (findFieldIndex(fn.domain, fields[index].name) === -1) return false;
  }
  return true;
};

const BUILTIN_KIND_NONE = 0;
const BUILTIN_KIND_OBJECT_DATA = 1;
const BUILTIN_KIND_ASYNC_RESOURCE = 2;
const BUILTIN_KIND_COMBINATOR_ELEMENT = 3;
const BUILTIN_KIND_FINALLY = 4;
const BUILTIN_KIND_ASYNC_FROM_SYNC_CLOSE = 5;
const BUILTIN_KIND_NAMED = 6;
const BUILTIN_KIND_AWAIT = 7;
const BUILTIN_KIND_DEFAULT_CONSTRUCTOR = 8;

const BUILTIN_KINDS = new Map<string, number>();
for (const name of OBJECT_DATA_BUILTINS) BUILTIN_KINDS.set(name, BUILTIN_KIND_OBJECT_DATA);
for (const name of ASYNC_RESOURCE_BUILTINS) BUILTIN_KINDS.set(name, BUILTIN_KIND_ASYNC_RESOURCE);
for (const name of COMBINATOR_ELEMENT_BUILTINS) {
  BUILTIN_KINDS.set(name, BUILTIN_KIND_COMBINATOR_ELEMENT);
}
for (const name of FINALLY_BUILTINS) BUILTIN_KINDS.set(name, BUILTIN_KIND_FINALLY);
BUILTIN_KINDS.set("AsyncFromSync close", BUILTIN_KIND_ASYNC_FROM_SYNC_CLOSE);
for (const name of NAMED_BUILTINS) BUILTIN_KINDS.set(name, BUILTIN_KIND_NAMED);
BUILTIN_KINDS.set("Await fulfilled", BUILTIN_KIND_AWAIT);
BUILTIN_KINDS.set("Await rejected", BUILTIN_KIND_AWAIT);
BUILTIN_KINDS.set("Class default", BUILTIN_KIND_DEFAULT_CONSTRUCTOR);

const getBuiltinKind = (slots: Value): number => {
  const id = getList(get(slots, FIELDS.id));
  if (id.length === 2) {
    return BUILTIN_KINDS.get(`${String(id[0])} ${String(id[1])}`) ?? BUILTIN_KIND_NONE;
  }
  return BUILTIN_KINDS.get(id.map(String).join(" ")) ?? BUILTIN_KIND_NONE;
};

const classElementRefs = (slots: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(slots, FIELDS.fields, realm, refs, path, elementListRefs);
  fieldRefs(slots, FIELDS.privateMethods, realm, refs, path, elementListRefs);
  if (!isModelValue(get(slots, FIELDS.initializers), "Empty")) {
    fieldRefs(slots, FIELDS.initializers, realm, refs, path, valueRefs);
  }
};

const mapEntryRefs = (entry: Value, realm: Realm, refs: number[], path: Path) => {
  if (isModelValue(entry, "Empty")) return;
  fieldRefs(entry, FIELDS.key, realm, refs, path, maybeRef);
  fieldRefs(entry, FIELDS.value, realm, refs, path, maybeRef);
};

const mapDataRefs = (list: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(list, realm, refs, path, mapEntryRefs);

const asyncResourceRefs = (data: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(data, FIELDS.run, realm, refs, path, objectRef);
  fieldRefs(data, FIELDS.destroy, realm, refs, path, objectRef);
};

const getCodeArgKinds = (realm: Realm, id: Value) => {
  const environment = realm.context?.environment;
  const definition = environment?.definitions.get("ProgramCodeArgs@ProgramCode");
  const table =
    environment === undefined || definition === undefined
      ? undefined
      : getStartupValue(definition, environment);
  if (table === undefined || typeof id !== "number") {
    throw new TlaEvaluationError("A suspended call has no types for its captures");
  }
  return getList(getList(table)[id - 1]);
};

const getFrameKinds = (frame: Value, realm: Realm): readonly FrameArg[] => {
  const step = getString(frame, FIELDS.step);
  if (step !== "Code") {
    const kinds = FRAME_ARGS.get(step);
    if (kinds === undefined) throw createUnkeptError("a call that test262's agent suspended");
    return kinds;
  }
  const captures = getCodeArgKinds(realm, getList(get(frame, FIELDS.args))[0]);
  const kinds: FrameArg[] = ["plain"];
  for (let index = 0; index < captures.length; index++) {
    const code = captures[index];
    if (typeof code !== "number") throw new TlaEvaluationError("A capture's type isn't a number");
    kinds.push(FRAME_ARG_KINDS[code]);
  }
  return kinds;
};

const capabilityRefs = (capability: Value, realm: Realm, refs: number[], path: Path) => {
  if (isModelValue(capability, "Empty")) return;
  fieldRefs(capability, FIELDS.promise, realm, refs, path, objectRef);
  fieldRefs(capability, FIELDS.resolve, realm, refs, path, maybeRef);
  fieldRefs(capability, FIELDS.reject, realm, refs, path, maybeRef);
};

const contextRefs = (context: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(context, FIELDS.lex, realm, refs, path, environmentRef);
  fieldRefs(context, FIELDS.var, realm, refs, path, environmentRef);
  fieldRefs(context, FIELDS.fn, realm, refs, path, maybeRef);
  fieldRefs(context, FIELDS.gen, realm, refs, path, maybeRef);
};

const iteratorRefs = (iterator: Value, realm: Realm, refs: number[], path: Path) => {
  if (isModelValue(iterator, "Empty")) return;
  if (getString(iterator, FIELDS.kind) === "js") {
    fieldRefs(iterator, FIELDS.iterator, realm, refs, path, maybeRef);
    fieldRefs(iterator, FIELDS.next, realm, refs, path, maybeRef);
  } else fieldRefs(iterator, FIELDS.list, realm, refs, path, valueRefs);
};

const referenceBaseRefs = (base: Value, realm: Realm, refs: number[], path: Path) => {
  if (getString(base, FIELDS.type) === "env")
    fieldRefs(base, FIELDS.env, realm, refs, path, environmentRef);
  else maybeRef(base, realm, refs, path);
};

const referenceRefs = (reference: Value, realm: Realm, refs: number[], path: Path) => {
  if (isModelValue(reference, "Empty") || getString(reference, FIELDS.type) !== "reference") {
    maybeRef(reference, realm, refs, path);
    return;
  }
  fieldRefs(reference, FIELDS.base, realm, refs, path, referenceBaseRefs);
  fieldRefs(reference, FIELDS.this, realm, refs, path, maybeRef);
};

const resourceRefs = (resource: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(resource, FIELDS.value, realm, refs, path, maybeRef);
  fieldRefs(resource, FIELDS.method, realm, refs, path, maybeRef);
};

const argRefs = (kind: FrameArg, value: Value, realm: Realm, refs: number[], path: Path) => {
  switch (kind) {
    case "state":
      throw createUnkeptError("a suspended call that holds a state");
    case "class":
      throw createUnkeptError("a suspended class definition");
    case "value":
      return maybeRef(value, realm, refs, path);
    case "values":
      return valueRefs(value, realm, refs, path);
    case "environment":
      return environmentRef(value, realm, refs, path);
    case "context":
      return contextRefs(value, realm, refs, path);
    case "reference":
      return referenceRefs(value, realm, refs, path);
    case "completion":
      return fieldRefs(value, FIELDS.value, realm, refs, path, maybeRef);
    case "iterator":
      return iteratorRefs(value, realm, refs, path);
    case "loop":
      if (hasField(value, FIELDS.it)) fieldRefs(value, FIELDS.it, realm, refs, path, iteratorRefs);
      return;
    case "switch":
      return fieldRefs(value, FIELDS.input, realm, refs, path, maybeRef);
    case "resources":
      return tupleRefs(value, realm, refs, path, resourceRefs);
    case "result":
      return fieldRefs(value, FIELDS.c, realm, refs, path, completionRefs);
    case "binding":
      return fieldRefs(value, FIELDS.c, realm, refs, path, resolvedBindingRefs);
    case "list":
      return fieldRefs(value, FIELDS.c, realm, refs, path, listCompletionRefs);
    case "callee":
      return fieldRefs(value, FIELDS.c, realm, refs, path, calleeCompletionRefs);
    case "index":
    case "plain":
    case "node":
      return;
  }
};

const frameArgsRefs = (frame: Value, realm: Realm, refs: number[], path: Path) => {
  const kinds = getFrameKinds(frame, realm);
  const args = getList(get(frame, FIELDS.args));
  path.steps.push(getFieldIndex(toFiniteFunction(frame), FIELDS.args) * 2);
  for (let index = 0; index < args.length; index++) {
    path.steps.push(index * 2 + 1);
    argRefs(kinds[index], args[index], realm, refs, path);
    path.steps.pop();
  }
  path.steps.pop();
};

const framesRefs = (frames: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(frames, realm, refs, path, frameArgsRefs);

const reactionRefs = (reaction: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(reaction, FIELDS.capability, realm, refs, path, capabilityRefs);
  fieldRefs(reaction, FIELDS.handler, realm, refs, path, maybeRef);
  fieldRefs(reaction, FIELDS.contextFrame, realm, refs, path, maybeRef);
};

const reactionListRefs = (list: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(list, realm, refs, path, reactionRefs);

const completionRefs = (completion: Value, realm: Realm, refs: number[], path: Path) =>
  fieldRefs(completion, FIELDS.value, realm, refs, path, maybeRef);

const resolvedBindingRefs = (completion: Value, realm: Realm, refs: number[], path: Path) =>
  fieldRefs(completion, FIELDS.value, realm, refs, path, referenceRefs);

const listCompletionRefs = (completion: Value, realm: Realm, refs: number[], path: Path) =>
  fieldRefs(completion, FIELDS.value, realm, refs, path, valueRefs);

const calleeRefs = (callee: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(callee, FIELDS.f, realm, refs, path, maybeRef);
  fieldRefs(callee, FIELDS.this, realm, refs, path, maybeRef);
};

const calleeCompletionRefs = (completion: Value, realm: Realm, refs: number[], path: Path) =>
  fieldRefs(completion, FIELDS.value, realm, refs, path, calleeRefs);

const requestRefs = (request: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(request, FIELDS.completion, realm, refs, path, completionRefs);
  fieldRefs(request, FIELDS.capability, realm, refs, path, capabilityRefs);
};

const requestListRefs = (list: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(list, realm, refs, path, requestRefs);

const ownerRefs = (owner: Value, realm: Realm, refs: number[], path: Path) => {
  if (getString(owner, FIELDS.kind) === "async") {
    fieldRefs(owner, FIELDS.capability, realm, refs, path, capabilityRefs);
  } else fieldRefs(owner, FIELDS.generator, realm, refs, path, objectRef);
};

const awaitRefs = (data: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(data, FIELDS.owner, realm, refs, path, ownerRefs);
  fieldRefs(data, FIELDS.frames, realm, refs, path, framesRefs);
};

const combinatorRefs = (comb: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(comb, FIELDS.c, realm, refs, path, objectRef);
  fieldRefs(comb, FIELDS.cap, realm, refs, path, capabilityRefs);
  fieldRefs(comb, FIELDS.resolve, realm, refs, path, objectRef);
  fieldRefs(comb, FIELDS.cell, realm, refs, path, objectRef);
};

const combinatorElementRefs = (data: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(data, FIELDS.comb, realm, refs, path, combinatorRefs);
  fieldRefs(data, FIELDS.called, realm, refs, path, objectRef);
};

const concatItemRefs = (item: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(item, FIELDS.method, realm, refs, path, objectRef);
  fieldRefs(item, FIELDS.iterable, realm, refs, path, objectRef);
};

const concatItemListRefs = (list: Value, realm: Realm, refs: number[], path: Path) =>
  tupleRefs(list, realm, refs, path, concatItemRefs);

const helperRefs = (slots: Value, realm: Realm, refs: number[], path: Path) => {
  const kind = getString(slots, FIELDS.kind);
  if (kind === "concat") {
    fieldRefs(slots, FIELDS.items, realm, refs, path, concatItemListRefs);
    fieldRefs(slots, FIELDS.inner, realm, refs, path, iteratorRefs);
  } else {
    fieldRefs(slots, FIELDS.iterated, realm, refs, path, iteratorRefs);
    fieldRefs(slots, FIELDS.fn, realm, refs, path, maybeRef);
    fieldRefs(slots, FIELDS.inner, realm, refs, path, iteratorRefs);
    fieldRefs(slots, FIELDS.buffer, realm, refs, path, valueRefs);
  }
};

const finallyRefs = (data: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(data, FIELDS.onFinally, realm, refs, path, objectRef);
  fieldRefs(data, FIELDS.c, realm, refs, path, objectRef);
};

const CLASSES_WITHOUT_REFS = new Set(["weakMap", "weakSet", "weakRef", "stringIterator"]);

const CELL_PROMISE_FIELDS: readonly Field[] = [FIELDS.promise];
const CELL_REJECT_RESOLVE_FIELDS: readonly Field[] = [FIELDS.reject, FIELDS.resolve];
const CELL_VALUE_FIELDS: readonly Field[] = [FIELDS.value];
const CELL_REMAINING_VALUES_FIELDS: readonly Field[] = [FIELDS.remaining, FIELDS.values];
const CELL_KEYS_REMAINING_VALUES_FIELDS: readonly Field[] = [
  FIELDS.keys,
  FIELDS.remaining,
  FIELDS.values,
];
const CELL_CALLED_FIELDS: readonly Field[] = [FIELDS.called];

const slotRefs = (object: Value, realm: Realm, refs: number[], path: Path) => {
  const objectClass = getString(object, FIELDS.class);
  const slots = get(object, FIELDS.slots);
  const trackPath = path.located !== undefined;
  if (trackPath) path.steps.push(getFieldIndex(toFiniteFunction(object), FIELDS.slots) * 2);
  if (PLAIN_CLASSES.has(objectClass)) {
    if (hasField(slots, FIELDS.initializers)) {
      fieldRefs(slots, FIELDS.initializers, realm, refs, path, valueRefs);
    }
  } else if (objectClass === "function") {
    fieldRefs(slots, FIELDS.env, realm, refs, path, environmentRef);
    fieldRefs(slots, FIELDS.home, realm, refs, path, maybeRef);
    classElementRefs(slots, realm, refs, path);
  } else if (objectClass === "bound") {
    fieldRefs(slots, FIELDS.target, realm, refs, path, objectRef);
    fieldRefs(slots, FIELDS.this, realm, refs, path, maybeRef);
    fieldRefs(slots, FIELDS.args, realm, refs, path, valueRefs);
  } else if (objectClass === "map") {
    fieldRefs(slots, FIELDS.mapData, realm, refs, path, mapDataRefs);
  } else if (objectClass === "set") {
    fieldRefs(slots, FIELDS.setData, realm, refs, path, valueRefs);
  } else if (VIEW_CLASSES.has(objectClass)) {
    fieldRefs(slots, FIELDS.buffer, realm, refs, path, maybeRef);
  } else if (INTL_CLASSES.has(objectClass)) {
    for (const field of INTL_SLOTS) {
      if (hasField(slots, field)) fieldRefs(slots, field, realm, refs, path, maybeRef);
    }
  } else if (objectClass === "proxy") {
    fieldRefs(slots, FIELDS.target, realm, refs, path, maybeRef);
    fieldRefs(slots, FIELDS.handler, realm, refs, path, maybeRef);
  } else if (objectClass === "arrayIterator") {
    fieldRefs(slots, FIELDS.iterated, realm, refs, path, maybeRef);
  } else if (objectClass === "asyncFromSync") {
    fieldRefs(slots, FIELDS.sync, realm, refs, path, iteratorRefs);
  } else if (objectClass === "mapIterator" || objectClass === "setIterator") {
    fieldRefs(slots, FIELDS.collection, realm, refs, path, objectRef);
  } else if (objectClass === "regexpStringIterator") {
    fieldRefs(slots, FIELDS.r, realm, refs, path, objectRef);
  } else if (objectClass === "forInIterator") {
    fieldRefs(slots, FIELDS.object, realm, refs, path, objectRef);
  } else if (objectClass === "wrapForValidIterator") {
    fieldRefs(slots, FIELDS.iterated, realm, refs, path, iteratorRefs);
  } else if (objectClass === "iteratorHelper") {
    helperRefs(slots, realm, refs, path);
  } else if (objectClass === "promise") {
    fieldRefs(slots, FIELDS.result, realm, refs, path, maybeRef);
    if (getString(slots, FIELDS.state) === "pending") {
      fieldRefs(slots, FIELDS.fulfillReactions, realm, refs, path, reactionListRefs);
      fieldRefs(slots, FIELDS.rejectReactions, realm, refs, path, reactionListRefs);
    }
  } else if (objectClass === "generator" || objectClass === "asyncGenerator") {
    fieldRefs(slots, FIELDS.ctx, realm, refs, path, contextRefs);
    fieldRefs(slots, FIELDS.frames, realm, refs, path, framesRefs);
    fieldRefs(slots, FIELDS.queue, realm, refs, path, requestListRefs);
  } else if (objectClass === "cell" && hasExactFields(slots, CELL_PROMISE_FIELDS)) {
    fieldRefs(slots, FIELDS.promise, realm, refs, path, maybeRef);
  } else if (objectClass === "cell" && hasExactFields(slots, CELL_REJECT_RESOLVE_FIELDS)) {
    fieldRefs(slots, FIELDS.resolve, realm, refs, path, maybeRef);
    fieldRefs(slots, FIELDS.reject, realm, refs, path, maybeRef);
  } else if (objectClass === "cell" && hasExactFields(slots, CELL_VALUE_FIELDS)) {
    fieldRefs(slots, FIELDS.value, realm, refs, path, maybeRef);
  } else if (
    objectClass === "cell" &&
    (hasExactFields(slots, CELL_REMAINING_VALUES_FIELDS) ||
      hasExactFields(slots, CELL_KEYS_REMAINING_VALUES_FIELDS) ||
      hasExactFields(slots, CELL_CALLED_FIELDS))
  ) {
    if (hasField(slots, FIELDS.values))
      fieldRefs(slots, FIELDS.values, realm, refs, path, valueRefs);
  } else if (objectClass === "cell" && hasField(slots, FIELDS.onFulfilled)) {
    for (const field of FROM_ASYNC_VALUE_SLOTS) {
      if (hasField(slots, field)) fieldRefs(slots, field, realm, refs, path, maybeRef);
    }
  } else if (
    objectClass === "finalizationRegistry" &&
    getList(get(slots, FIELDS.cells)).length === 0
  ) {
    fieldRefs(slots, FIELDS.cleanupCallback, realm, refs, path, objectRef);
  } else if (objectClass === "builtin") {
    const builtinKind = getBuiltinKind(slots);
    if (hasExactFields(slots, BUILTIN_SLOT_FIELDS)) {
      if (builtinKind === BUILTIN_KIND_OBJECT_DATA) {
        fieldRefs(slots, FIELDS.data, realm, refs, path, objectRef);
      } else if (builtinKind === BUILTIN_KIND_ASYNC_RESOURCE) {
        fieldRefs(slots, FIELDS.data, realm, refs, path, asyncResourceRefs);
      } else if (builtinKind === BUILTIN_KIND_COMBINATOR_ELEMENT) {
        fieldRefs(slots, FIELDS.data, realm, refs, path, combinatorElementRefs);
      } else if (builtinKind === BUILTIN_KIND_FINALLY) {
        fieldRefs(slots, FIELDS.data, realm, refs, path, finallyRefs);
      } else if (builtinKind === BUILTIN_KIND_ASYNC_FROM_SYNC_CLOSE) {
        fieldRefs(slots, FIELDS.data, realm, refs, path, iteratorRefs);
      } else if (builtinKind === BUILTIN_KIND_AWAIT) {
        fieldRefs(slots, FIELDS.data, realm, refs, path, awaitRefs);
      } else if (
        builtinKind !== BUILTIN_KIND_NAMED &&
        !isModelValue(get(slots, FIELDS.data), "Empty")
      ) {
        throw createUnkeptError(`an object of class ${objectClass}`);
      }
    } else if (
      builtinKind === BUILTIN_KIND_DEFAULT_CONSTRUCTOR &&
      hasExactFields(slots, DEFAULT_CONSTRUCTOR_SLOT_FIELDS)
    ) {
      classElementRefs(slots, realm, refs, path);
    } else {
      throw createUnkeptError(`an object of class ${objectClass}`);
    }
  } else if (!CLASSES_WITHOUT_REFS.has(objectClass)) {
    throw createUnkeptError(`an object of class ${objectClass}`);
  }
  if (trackPath) path.steps.pop();
};

const getIndex = (key: Value) => {
  const val = get(key, FIELDS.value);
  if (val instanceof TextUnits) {
    const text = val.text;
    let total = 0;
    for (let index = 0; index < text.length; index++) {
      total = total * 10 + text.charCodeAt(index) - 48;
    }
    return total;
  }
  const units = getList(val);
  let total = 0;
  for (let index = 0; index < units.length; index++) {
    total = total * 10 + Number(units[index]) - 48;
  }
  return total;
};

const descriptorRefs = (descriptor: Value, realm: Realm, refs: number[], path: Path) => {
  if (typeof descriptor === "object" && descriptor.kind === "Function") {
    const shape = descriptor.shape > 0 ? descriptor.shape : getShape(descriptor);
    let valIdx: number;
    let getIdx: number;
    let setIdx: number;
    if (shape > 0 && shape === cachedDescShape) {
      valIdx = cachedDescValIdx;
      getIdx = cachedDescGetIdx;
      setIdx = cachedDescSetIdx;
    } else {
      valIdx = shape > 0 ? FIELDS.value.slots[shape] : findFieldIndex(descriptor.domain, "value");
      getIdx = shape > 0 ? FIELDS.get.slots[shape] : findFieldIndex(descriptor.domain, "get");
      setIdx = shape > 0 ? FIELDS.set.slots[shape] : findFieldIndex(descriptor.domain, "set");
      if (shape > 0 && valIdx >= 0 && getIdx >= 0 && setIdx >= 0) {
        cachedDescShape = shape;
        cachedDescValIdx = valIdx;
        cachedDescGetIdx = getIdx;
        cachedDescSetIdx = setIdx;
      }
    }
    if (valIdx >= 0 && getIdx >= 0 && setIdx >= 0) {
      const range = descriptor.range;
      const trackPath = path.located !== undefined;
      const val = range[valIdx];
      if (typeof val === "object" && val.kind === "Function") {
        if (trackPath) {
          path.steps.push(valIdx * 2);
          objectRef(val, realm, refs, path);
          path.steps.pop();
        } else {
          objectRef(val, realm, refs, path);
        }
      } else if (!(
        typeof val === "object" &&
        val.kind === "ModelValue" &&
        (val.name === "Absent" || val.name === "Empty")
      )) {
        if (trackPath) {
          path.steps.push(valIdx * 2);
          objectRef(val, realm, refs, path);
          path.steps.pop();
        } else {
          objectRef(val, realm, refs, path);
        }
      }
      const getter = range[getIdx];
      if (typeof getter === "object" && getter.kind === "Function") {
        if (trackPath) {
          path.steps.push(getIdx * 2);
          objectRef(getter, realm, refs, path);
          path.steps.pop();
        } else {
          objectRef(getter, realm, refs, path);
        }
      } else if (!(
        typeof getter === "object" &&
        getter.kind === "ModelValue" &&
        (getter.name === "Absent" || getter.name === "Empty")
      )) {
        if (trackPath) {
          path.steps.push(getIdx * 2);
          objectRef(getter, realm, refs, path);
          path.steps.pop();
        } else {
          objectRef(getter, realm, refs, path);
        }
      }
      const setter = range[setIdx];
      if (typeof setter === "object" && setter.kind === "Function") {
        if (trackPath) {
          path.steps.push(setIdx * 2);
          objectRef(setter, realm, refs, path);
          path.steps.pop();
        } else {
          objectRef(setter, realm, refs, path);
        }
      } else if (!(
        typeof setter === "object" &&
        setter.kind === "ModelValue" &&
        (setter.name === "Absent" || setter.name === "Empty")
      )) {
        if (trackPath) {
          path.steps.push(setIdx * 2);
          objectRef(setter, realm, refs, path);
          path.steps.pop();
        } else {
          objectRef(setter, realm, refs, path);
        }
      }
      return;
    }
  }
  fieldRefs(descriptor, FIELDS.value, realm, refs, path, maybeRef);
  fieldRefs(descriptor, FIELDS.get, realm, refs, path, maybeRef);
  fieldRefs(descriptor, FIELDS.set, realm, refs, path, maybeRef);
};

const positionRefs = (
  holder: FunctionValue,
  position: number,
  realm: Realm,
  refs: number[],
  path: Path,
  getRefs: Refs,
) => {
  if (path.located !== undefined) {
    path.steps.push(position * 2);
    getRefs(holder.range[position], realm, refs, path);
    path.steps.pop();
  } else {
    getRefs(holder.range[position], realm, refs, path);
  }
};

const bucketRefs = (value: Value, realm: Realm, refs: number[], path: Path) => {
  const bucket = toFiniteFunction(value);
  let previous = -Infinity;
  let isInOrder = true;
  for (let position = 0; position < bucket.domain.length && isInOrder; position++) {
    const keyIndex = getIndex(bucket.domain[position]);
    isInOrder = keyIndex >= previous;
    previous = keyIndex;
  }
  if (isInOrder) {
    for (let position = 0; position < bucket.range.length; position++) {
      positionRefs(bucket, position, realm, refs, path, descriptorRefs);
    }
    return;
  }
  for (const pair of bucket.domain
    .map((key, position) => ({ index: getIndex(key), position }))
    .sort((left, right) => left.index - right.index))
    positionRefs(bucket, pair.position, realm, refs, path, descriptorRefs);
};

const objectRefs = (object: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(object, FIELDS.proto, realm, refs, path, maybeRef);
  const props = toFiniteFunction(get(object, FIELDS.props));
  const trackPath = path.located !== undefined;
  if (trackPath) path.steps.push(getFieldIndex(toFiniteFunction(object), FIELDS.props) * 2);
  let namedPosition = -1;
  let isAscending = true;
  let previousBucket = -Infinity;
  for (let position = 0; position < props.domain.length; position++) {
    const bucket = props.domain[position];
    if (bucket === NAMED_BUCKET) namedPosition = position;
    else {
      if (Number(bucket) < previousBucket) isAscending = false;
      previousBucket = Number(bucket);
    }
  }
  if (isAscending) {
    for (let position = 0; position < props.domain.length; position++) {
      if (props.domain[position] !== NAMED_BUCKET) {
        positionRefs(props, position, realm, refs, path, bucketRefs);
      }
    }
  } else {
    for (const entry of props.domain
      .map((bucket, position) => ({ bucket, position }))
      .filter((innerEntry) => innerEntry.bucket !== NAMED_BUCKET)
      .sort((left, right) => Number(left.bucket) - Number(right.bucket)))
      positionRefs(props, entry.position, realm, refs, path, bucketRefs);
  }
  const keys = getList(get(object, FIELDS.keys));
  const keyCount = keys.length;
  if (keyCount > 0) {
    let named: FunctionValue | undefined;
    let namedDomain: readonly Value[] | undefined;
    let namedIndex: Map<Value, number> | undefined;
    let hasSymbol = false;
    if (namedPosition !== -1) {
      named = toFiniteFunction(props.range[namedPosition]);
      namedDomain = named.domain;
      if (namedDomain.length > 8) {
        namedIndex = namedDomainIndex.get(namedDomain);
        if (namedIndex === undefined) {
          namedIndex = new Map<Value, number>();
          for (let i = 0; i < namedDomain.length; i++) namedIndex.set(namedDomain[i], i);
          namedDomainIndex.set(namedDomain, namedIndex);
        }
      }
      if (trackPath) path.steps.push(namedPosition * 2);
    }
    const findNamedPos = (fn: FunctionValue, key: Value): number => {
      if (namedIndex !== undefined) {
        const pos = namedIndex.get(key);
        return pos !== undefined ? pos : getKeyPosition(fn, key);
      }
      const dom = namedDomain!;
      for (let i = 0; i < dom.length; i++) {
        if (dom[i] === key) return i;
      }
      return getKeyPosition(fn, key);
    };
    for (let index = 0; index < keyCount; index++) {
      const key = keys[index];
      let keyType: unknown;
      if (typeof key === "object" && key.kind === "Function" && key.shape > 0) {
        if (key.shape === cachedTypedShape) keyType = key.range[cachedTypedTypeIdx];
        else if (key.shape === cachedObjRefShape) keyType = key.range[cachedObjRefTypeIdx];
        else keyType = getString(key, FIELDS.type);
      } else {
        keyType = getString(key, FIELDS.type);
      }
      if (keyType === "string") {
        if (named === undefined) throw new TlaEvaluationError("A key has no bucket");
        positionRefs(named, findNamedPos(named, key), realm, refs, path, descriptorRefs);
      } else if (keyType === "symbol") {
        hasSymbol = true;
      }
    }
    if (hasSymbol) {
      for (let index = 0; index < keyCount; index++) {
        const key = keys[index];
        let keyType: unknown;
        if (typeof key === "object" && key.kind === "Function" && key.shape > 0) {
          if (key.shape === cachedTypedShape) keyType = key.range[cachedTypedTypeIdx];
          else if (key.shape === cachedObjRefShape) keyType = key.range[cachedObjRefTypeIdx];
          else keyType = getString(key, FIELDS.type);
        } else {
          keyType = getString(key, FIELDS.type);
        }
        if (keyType !== "symbol") continue;
        if (named === undefined) throw new TlaEvaluationError("A key has no bucket");
        positionRefs(named, findNamedPos(named, key), realm, refs, path, descriptorRefs);
      }
    }
    if (named !== undefined && trackPath) path.steps.pop();
  }
  if (trackPath) path.steps.pop();
  fieldRefs(object, FIELDS.privs, realm, refs, path, elementListRefs);
  slotRefs(object, realm, refs, path);
};

const compareUnitValues = (left: Value, right: Value): number => {
  if (left instanceof TextUnits && right instanceof TextUnits) {
    return left.text < right.text ? -1 : left.text > right.text ? 1 : 0;
  }
  const leftUnits = left instanceof TextUnits ? undefined : getList(left);
  const rightUnits = right instanceof TextUnits ? undefined : getList(right);
  if (leftUnits === undefined && rightUnits !== undefined) {
    const lt = (left as TextUnits).text;
    const min = Math.min(lt.length, rightUnits.length);
    for (let i = 0; i < min; i++) {
      const diff = lt.charCodeAt(i) - Number(rightUnits[i]);
      if (diff !== 0) return diff;
    }
    return lt.length - rightUnits.length;
  }
  if (leftUnits !== undefined && rightUnits === undefined) {
    const rt = (right as TextUnits).text;
    const min = Math.min(leftUnits.length, rt.length);
    for (let i = 0; i < min; i++) {
      const diff = Number(leftUnits[i]) - rt.charCodeAt(i);
      if (diff !== 0) return diff;
    }
    return leftUnits.length - rt.length;
  }
  const lu = leftUnits as Value[];
  const ru = rightUnits as Value[];
  const min = Math.min(lu.length, ru.length);
  for (let index = 0; index < min; index++) {
    if (lu[index] !== ru[index]) return Number(lu[index]) - Number(ru[index]);
  }
  return lu.length - ru.length;
};

const bindingDomainOrder = new WeakMap<readonly Value[], Int32Array | null>();
const namedDomainIndex = new WeakMap<readonly Value[], Map<Value, number>>();

const bindingValueRefs = (binding: Value, realm: Realm, refs: number[], path: Path) =>
  fieldRefs(binding, FIELDS.value, realm, refs, path, maybeRef);

const bindingRefs = (bindings: Value, realm: Realm, refs: number[], path: Path) => {
  const functionValue = toFiniteFunction(bindings);
  const domain = functionValue.domain;
  const len = domain.length;
  if (len <= 1) {
    if (len === 1) positionRefs(functionValue, 0, realm, refs, path, bindingValueRefs);
    return;
  }
  let cachedOrder = bindingDomainOrder.get(domain);
  if (cachedOrder === undefined) {
    let isOrdered = true;
    for (let position = 1; position < len; position++) {
      if (compareUnitValues(domain[position - 1], domain[position]) > 0) {
        isOrdered = false;
        break;
      }
    }
    if (isOrdered) {
      cachedOrder = null;
    } else {
      const indices = new Int32Array(len);
      for (let i = 0; i < len; i++) indices[i] = i;
      indices.sort((left, right) => compareUnitValues(domain[left], domain[right]));
      cachedOrder = indices;
    }
    bindingDomainOrder.set(domain, cachedOrder);
  }
  if (cachedOrder === null) {
    for (let position = 0; position < len; position++) {
      positionRefs(functionValue, position, realm, refs, path, bindingValueRefs);
    }
    return;
  }
  for (let index = 0; index < len; index++) {
    positionRefs(functionValue, cachedOrder[index], realm, refs, path, bindingValueRefs);
  }
};

const environmentRefs = (environment: Value, realm: Realm, refs: number[], path: Path) => {
  fieldRefs(environment, FIELDS.outer, realm, refs, path, environmentRef);
  const kind = getString(environment, FIELDS.kind);
  if (kind === "declarative" || kind === "catch") {
    fieldRefs(environment, FIELDS.b, realm, refs, path, bindingRefs);
  } else if (kind === "function") {
    fieldRefs(environment, FIELDS.b, realm, refs, path, bindingRefs);
    fieldRefs(environment, FIELDS.this, realm, refs, path, maybeRef);
    fieldRefs(environment, FIELDS.fn, realm, refs, path, objectRef);
    fieldRefs(environment, FIELDS.newTarget, realm, refs, path, maybeRef);
  } else if (kind === "object") fieldRefs(environment, FIELDS.obj, realm, refs, path, objectRef);
  else if (kind === "global") fieldRefs(environment, FIELDS.this, realm, refs, path, maybeRef);
  else if (kind === "module") fieldRefs(environment, FIELDS.b, realm, refs, path, bindingRefs);
  else throw createUnkeptError(`an environment of kind ${kind}`);
};

const moduleRefs = (module: Value, realm: Realm, refs: number[], path: Path) => {
  const environment = get(module, FIELDS.env);
  if (environment !== 0) environmentRef(environment, realm, refs, path);
  for (const field of [
    FIELDS.namespace,
    FIELDS.deferredNamespace,
    FIELDS.meta,
    FIELDS.value,
    FIELDS.moduleSource,
    FIELDS.error,
  ])
    maybeRef(get(module, field), realm, refs, path);
  const capability = get(module, FIELDS.capability);
  if (isModelValue(capability, "Empty")) return;
  objectRef(get(capability, FIELDS.promise), realm, refs, path);
  maybeRef(get(capability, FIELDS.resolve), realm, refs, path);
  maybeRef(get(capability, FIELDS.reject), realm, refs, path);
};

const IN_PLACE = 1;
const EDGES_UNMOVED = 2;
const BY_RECORD = 4;
const HAS_CLOCK = 8;

interface HeapWalk {
  numbers: Int32Array;
  nodes: Int32Array;
  flags: Uint8Array;
  starts: Int32Array;
  ends: Int32Array;
  renamed: Int32Array;
  renamedCount: number;
}

const createHeapWalk = (size: number): HeapWalk => ({
  numbers: new Int32Array(size),
  nodes: new Int32Array(size),
  flags: new Uint8Array(size),
  starts: new Int32Array(size),
  ends: new Int32Array(size),
  renamed: new Int32Array(4 * size),
  renamedCount: 0,
});

const OBJECT_WALK = createHeapWalk(0);
const ENVIRONMENT_WALK = createHeapWalk(0);

const resetHeapWalk = (walk: HeapWalk, size: number) => {
  if (walk.numbers.length <= size) Object.assign(walk, createHeapWalk(2 * size + 1));
  else {
    walk.numbers.fill(0, 0, size + 1);
    walk.nodes.fill(0, 0, size + 1);
    walk.flags.fill(0, 0, size + 1);
    walk.starts.fill(0, 0, size + 1);
    walk.ends.fill(0, 0, size + 1);
  }
  walk.renamedCount = 0;
  return walk;
};

const NULL = createRecord([["type", "null"]]);

interface WalkLog {
  state: Value | undefined;
  realm: Realm;
  objectCount: number;
  environmentCount: number;
  weakMaps: Int32Array;
  weakNodes: Int32Array;
}

export class CanonicalOut implements FunctionValue {
  readonly kind = "Function";
  domain: Value[] = [];
  range: Value[] = [];
  hash: number;
  fingerprint: number;
  writtenKeys: Value[] | undefined = undefined;
  functionClass: FunctionValue["functionClass"];
  shape: number;
  flags: number;
  log: WalkLog;

  constructor(empty: FunctionValue, log: WalkLog) {
    this.hash = empty.hash;
    this.fingerprint = empty.fingerprint;
    this.functionClass = empty.functionClass;
    this.shape = empty.shape;
    this.flags = empty.flags | VALUE_UNSHARED;
    this.log = log;
  }
}

const isSameRecord = (record: Value | undefined, page: CanonicalPage, slot: number) =>
  record !== undefined &&
  (record === page.records[slot] || valuesEqual(record, getPageRecord(page, slot)));

export const createCanonicalOut = (
  numbers: Int32Array,
  weakMaps: Int32Array,
  weakNodes: Int32Array,
) =>
  new CanonicalOut(toFiniteFunction(createTuple([])), {
    state: undefined,
    realm: {
      objects: numbers[0],
      environments: numbers[1],
      context: undefined,
      isClockScan: false,
      foundClock: false,
    },
    objectCount: numbers[2],
    environmentCount: numbers[3],
    weakMaps,
    weakNodes,
  });

export const getCanonicalOutNumbers = (out: CanonicalOut) =>
  Int32Array.of(
    out.log.realm.objects,
    out.log.realm.environments,
    out.log.objectCount,
    out.log.environmentCount,
  );

export const attachWalkLogs = (state: Value[]) => {
  for (const value of state) {
    if (!isRecordValue(value)) continue;
    const index = getFieldIndex(value, FIELDS.out);
    const out = index === -1 ? undefined : value.range[index];
    if (out instanceof CanonicalOut && out.log.state === undefined) out.log.state = value;
  }
};

const STEP_FIELDS = new Set(["objs", "envs", "envsHeld", "written", "writeMark", "out"]);

const getSlotEdges = (page: CanonicalPage, slot: number) =>
  page.edges.subarray(page.edges[EDGE_STARTS + slot], page.edges[EDGE_STARTS + slot + 1]);

const areSameEdges = (refs: number[], edges: Int32Array) =>
  refs.length === edges.length && refs.every((ref, index) => ref === edges[index]);

interface SuspendedChanges {
  pendingPromise: Record<string, (inner: Value) => Value>;
  generator: Record<string, (inner: Value) => Value>;
  awaitData: Record<string, (inner: Value) => Value>;
  combinatorElementData: Record<string, (inner: Value) => Value>;
  asyncFromSync: Record<string, (inner: Value) => Value>;
  asyncFromSyncClose: Record<string, (inner: Value) => Value>;
  wrapForValidIterator: Record<string, (inner: Value) => Value>;
  concatHelper: Record<string, (inner: Value) => Value>;
  helper: Record<string, (inner: Value) => Value>;
}

const createSuspendedChanges = (
  realm: Realm,
  renameValue: (value: Value) => Value,
  renameMaybe: (value: Value) => Value,
  renameEnvironment: (environment: Value) => Value,
  renameValues: (list: Value) => Value,
): SuspendedChanges => {
  const capabilityChanges = { promise: renameValue, resolve: renameMaybe, reject: renameMaybe };
  const renameCapability = (capability: Value) =>
    isModelValue(capability, "Empty") ? capability : except(capability, capabilityChanges);
  const contextChanges = {
    lex: renameEnvironment,
    var: renameEnvironment,
    fn: renameMaybe,
    gen: renameMaybe,
  };
  const jsIteratorChanges = { iterator: renameMaybe, next: renameMaybe };
  const listIteratorChanges = { list: renameValues };
  const renameIterator = (iterator: Value) =>
    isModelValue(iterator, "Empty")
      ? iterator
      : except(
          iterator,
          getString(iterator, FIELDS.kind) === "js" ? jsIteratorChanges : listIteratorChanges,
        );
  const environmentBaseChanges = { env: renameEnvironment };
  const referenceChanges = {
    base: (base: Value) =>
      getString(base, FIELDS.type) === "env"
        ? except(base, environmentBaseChanges)
        : renameMaybe(base),
    this: renameMaybe,
  };
  const valueChanges = { value: renameMaybe };
  const loopChanges = { it: renameIterator };
  const switchChanges = { input: renameMaybe };
  const resourceChanges = { value: renameMaybe, method: renameMaybe };
  const empty = createModelValue("Empty");
  const resultChanges = {
    s: () => empty,
    c: (completion: Value) => except(completion, valueChanges),
  };
  const renameReference = (reference: Value) =>
    isModelValue(reference, "Empty") || getString(reference, FIELDS.type) !== "reference"
      ? renameMaybe(reference)
      : except(reference, referenceChanges);
  const referenceValueChanges = { value: renameReference };
  const bindingChanges = {
    s: () => empty,
    c: (completion: Value) => except(completion, referenceValueChanges),
  };
  const indexChanges = { s: () => empty };
  const listValueChanges = { value: renameValues };
  const listChanges = {
    s: () => empty,
    c: (completion: Value) => except(completion, listValueChanges),
  };
  const calleeFieldChanges = { f: renameMaybe, this: renameMaybe };
  const calleeValueChanges = { value: (callee: Value) => except(callee, calleeFieldChanges) };
  const calleeChanges = {
    s: () => empty,
    c: (completion: Value) => except(completion, calleeValueChanges),
  };
  const renameArg = (kind: FrameArg, value: Value) => {
    switch (kind) {
      case "value":
        return renameMaybe(value);
      case "values":
        return renameValues(value);
      case "environment":
        return renameEnvironment(value);
      case "context":
        return except(value, contextChanges);
      case "reference":
        return renameReference(value);
      case "completion":
        return except(value, valueChanges);
      case "iterator":
        return renameIterator(value);
      case "loop":
        return except(value, loopChanges);
      case "switch":
        return except(value, switchChanges);
      case "resources":
        return mapTuple(value, (resource) => except(resource, resourceChanges));
      case "result":
        return except(value, resultChanges);
      case "binding":
        return except(value, bindingChanges);
      case "index":
        return except(value, indexChanges);
      case "list":
        return except(value, listChanges);
      case "callee":
        return except(value, calleeChanges);
      case "state":
      case "class":
      case "plain":
      case "node":
        return value;
    }
  };
  const renameFrame = (frame: Value) => {
    const kinds = getFrameKinds(frame, realm);
    return except(frame, {
      args: (args) => mapTuple(args, (argument, index) => renameArg(kinds[index], argument)),
    });
  };
  const renameFrames = (frames: Value) => mapTuple(frames, renameFrame);
  const reactionChanges = {
    capability: renameCapability,
    handler: renameMaybe,
    contextFrame: renameMaybe,
  };
  const renameReactions = (reactions: Value) =>
    mapTuple(reactions, (reaction) => except(reaction, reactionChanges));
  const pendingPromiseChanges = {
    result: renameMaybe,
    fulfillReactions: renameReactions,
    rejectReactions: renameReactions,
  };
  const requestChanges = {
    completion: (completion: Value) => except(completion, valueChanges),
    capability: renameCapability,
  };
  const generatorChanges = {
    ctx: (context: Value) => except(context, contextChanges),
    frames: renameFrames,
    queue: (queue: Value) => mapTuple(queue, (request) => except(request, requestChanges)),
  };
  const asyncOwnerChanges = { capability: renameCapability };
  const generatorOwnerChanges = { generator: renameValue };
  const awaitDataChanges = {
    owner: (owner: Value) =>
      except(
        owner,
        getString(owner, FIELDS.kind) === "async" ? asyncOwnerChanges : generatorOwnerChanges,
      ),
    frames: renameFrames,
  };
  const concatItemChanges = { method: renameValue, iterable: renameValue };
  const combinatorChanges = {
    c: renameValue,
    cap: renameCapability,
    resolve: renameValue,
    cell: renameValue,
  };
  return {
    pendingPromise: pendingPromiseChanges,
    generator: generatorChanges,
    awaitData: awaitDataChanges,
    asyncFromSync: { sync: renameIterator },
    asyncFromSyncClose: { data: renameIterator },
    wrapForValidIterator: { iterated: renameIterator },
    concatHelper: {
      items: (items: Value) => mapTuple(items, (item) => except(item, concatItemChanges)),
      inner: renameIterator,
    },
    helper: {
      iterated: renameIterator,
      fn: renameMaybe,
      inner: renameIterator,
      buffer: renameValues,
    },
    combinatorElementData: {
      comb: (comb: Value) => except(comb, combinatorChanges),
      called: renameValue,
    },
  };
};

const canonicalStateOf = (
  state: Value,
  initial: Value,
  files: Value,
  isIncremental: boolean,
  context: Context | undefined,
): Value => {
  const isEmptyList = (field: Field) => getList(get(state, field)).length === 0;
  if (
    !isEmptyList(FIELDS.jobs) ||
    !isEmptyList(FIELDS.tasks) ||
    !valuesEqual(get(state, FIELDS.callers), NULL) ||
    getList(get(state, FIELDS.realms)).length > 1 ||
    !isEmptyList(FIELDS.waiters) ||
    !isEmptyList(FIELDS.disposables)
  ) {
    throw createUnkeptError("pending work");
  }
  const required = toFiniteFunction(get(state, FIELDS.required));
  if (required.range.some((entry) => get(entry, FIELDS.loaded) !== true)) {
    throw createUnkeptError("a module that require is loading");
  }
  const objs = get(state, FIELDS.objs);
  const envs = get(state, FIELDS.envs);
  const initialObjs = get(initial, FIELDS.objs);
  const realm: Realm = {
    objects: getNumber(initialObjs, FIELDS.size),
    environments: getNumber(get(initial, FIELDS.envs), FIELDS.size),
    context,
    isClockScan: false,
    foundClock: false,
  };
  const pages = getList(get(objs, FIELDS.pages));
  const initialPages = getList(get(initialObjs, FIELDS.pages));
  const getObject = createHeapReader(objs);
  const getInitialObject = createHeapReader(initialObjs);
  const getEnvironment = createHeapReader(envs);
  const environmentPages = getList(get(envs, FIELDS.pages));
  const getCanonicalPages = (heapPages: Value[]) =>
    heapPages.map((page) =>
      isIncremental &&
      isCanonicalPage(page) &&
      page.edges[0] === realm.objects &&
      page.edges[1] === realm.environments
        ? page
        : undefined,
    );
  const objectCanonicalPages = getCanonicalPages(pages);
  const environmentCanonicalPages = getCanonicalPages(environmentPages);
  const getSlot = (node: number) => ((node > 0 ? node : -node) - 1) & (PAGE_SIZE - 1);
  const getPage = (node: number) => {
    const page = (node > 0 ? objectCanonicalPages : environmentCanonicalPages)[
      ((node > 0 ? node : -node) - 1) >> PAGE_BITS
    ];
    return page === undefined || isWrittenSlot(page, getSlot(node)) ? undefined : page;
  };
  const rootPath: Path = { steps: [], located: undefined };
  const findReusedLog = () => {
    if (!isIncremental) return undefined;
    const out = get(state, FIELDS.out);
    const fromLog = out instanceof CanonicalOut ? out.log : undefined;
    const from = fromLog?.state;
    if (fromLog === undefined || from === undefined)
      return noteFallback("the start has no walk log");
    const fromObjs = get(from, FIELDS.objs);
    const fromFunction = toFiniteFunction(from);
    const stateFunction = toFiniteFunction(state);
    if (
      fromLog.realm.objects !== realm.objects ||
      fromLog.realm.environments !== realm.environments ||
      fromFunction.domain.length !== stateFunction.domain.length
    ) {
      return noteFallback("the realm or the fields differ");
    }
    let changedField: Value | undefined;
    if (fromFunction.domain === stateFunction.domain) {
      for (let index = 0; index < stateFunction.domain.length; index++) {
        const field = stateFunction.domain[index];
        if (STEP_FIELDS.has(String(field))) continue;
        const left = stateFunction.range[index];
        const right = fromFunction.range[index];
        if (left !== right && !valuesEqual(left, right)) {
          changedField = field;
          break;
        }
      }
    } else {
      changedField = stateFunction.domain.find(
        (field, index) =>
          !STEP_FIELDS.has(String(field)) &&
          !valuesEqual(stateFunction.range[index], applyFunction(from, field)),
      );
    }
    if (changedField !== undefined) return noteFallback(`the step changed ${String(changedField)}`);
    const written: number[] = [];
    const findWritten = (
      heapPages: Value[],
      fromPages: Value[],
      bound: number,
      sign: number,
      getRecord: (index: number) => Value,
      getRefs: (record: Value, refs: number[]) => void,
    ) => {
      for (let position = 0; position < fromPages.length; position++) {
        const page = heapPages[position];
        const fromPage = fromPages[position];
        if (page === fromPage) continue;
        if (!isCanonicalPage(fromPage)) {
          noteFallback("the start's page isn't canonical");
          return false;
        }
        const isDerived = isCanonicalPage(page) && page.edges === fromPage.edges;
        const records = isDerived ? undefined : getList(page);
        if (records !== undefined && records.length < fromPage.records.length) {
          noteFallback("the step freed what the start held");
          return false;
        }
        for (let slot = 0; slot < fromPage.records.length; slot++) {
          if (
            isDerived ? !isWrittenSlot(page, slot) : isSameRecord(records?.[slot], fromPage, slot)
          ) {
            continue;
          }
          const id = position * PAGE_SIZE + slot + 1;
          if (sign > 0 ? id <= realm.objects : id <= 0) {
            noteFallback("the step wrote a realm object");
            return false;
          }
          if (id > bound) continue;
          const refs: number[] = [];
          getRefs(getRecord(id), refs);
          if (!areSameEdges(refs, getSlotEdges(fromPage, slot))) {
            noteFallback(
              `the step changed the edges of a ${sign > 0 ? String(get(getRecord(id), FIELDS.class)) : "environment"}`,
            );
            return false;
          }
          written.push(sign * id);
        }
      }
      return true;
    };
    const fromObjectPages = getList(get(fromObjs, FIELDS.pages));
    const fromEnvironmentPages = getList(get(get(from, FIELDS.envs), FIELDS.pages));
    const isObjectsKept = findWritten(
      pages,
      fromObjectPages,
      realm.objects + fromLog.objectCount,
      1,
      getObject,
      (record, refs) => objectRefs(record, realm, refs, rootPath),
    );
    const isEnvironmentsKept =
      isObjectsKept &&
      findWritten(
        environmentPages,
        fromEnvironmentPages,
        realm.environments + fromLog.environmentCount,
        -1,
        getEnvironment,
        (record, refs) => environmentRefs(record, realm, refs, rootPath),
      );
    return isEnvironmentsKept
      ? {
          log: fromLog,
          written,
          fromObjectPages,
          fromEnvironmentPages,
          getFromObject: createHeapReader(fromObjs),
          fromObjectSize: getNumber(fromObjs, FIELDS.size),
        }
      : undefined;
  };
  const reused = findReusedLog();
  let isWeakRegionMoved = false;
  const objectBound = reused === undefined ? 0 : realm.objects + reused.log.objectCount;
  const environmentBound =
    reused === undefined ? 0 : realm.environments + reused.log.environmentCount;
  const collectChanged = (into: number[]) => {
    for (let position = 0; position < initialPages.length; position++) {
      const page = initialPages[position];
      if (pages[position] === page) continue;
      const high = Math.min((position + 1) * PAGE_SIZE, realm.objects);
      for (let id = position * PAGE_SIZE + 1; id <= high; id++) {
        if (!valuesEqual(getObject(id), getInitialObject(id))) into.push(id);
      }
    }
  };
  const changed: number[] = [];
  if (reused === undefined) collectChanged(changed);
  const objectWalk = resetHeapWalk(OBJECT_WALK, getNumber(objs, FIELDS.size));
  const environmentWalk = resetHeapWalk(ENVIRONMENT_WALK, getNumber(envs, FIELDS.size));
  const order: number[] = [];
  const weakMaps: number[] = [];
  const objectNumbers = objectWalk.numbers;
  const environmentNumbers = environmentWalk.numbers;
  let objectCount = 0;
  let environmentCount = 0;
  const reach = (node: number) => {
    if (node > 0) {
      if (node <= objectBound) return node;
      if (objectNumbers[node] !== 0) return objectNumbers[node];
      const number = realm.objects + ++objectCount;
      objectNumbers[node] = number;
      if (reused !== undefined && node <= reused.fromObjectSize && number !== node) {
        isWeakRegionMoved = true;
      }
      objectWalk.nodes[number] = node;
      order.push(node);
      return number;
    }
    if (-node <= environmentBound) return -node;
    if (environmentNumbers[-node] !== 0) return environmentNumbers[-node];
    const number = realm.environments + ++environmentCount;
    environmentNumbers[-node] = number;
    environmentWalk.nodes[number] = node;
    order.push(node);
    return number;
  };
  const getObjectNumber = (node: number) =>
    node > realm.objects && node <= objectBound ? node : objectNumbers[node];
  const getEnvironmentNumber = (environment: number) =>
    environment > realm.environments && environment <= environmentBound
      ? environment
      : environmentNumbers[environment];
  const reachEdges = (
    walk: HeapWalk,
    number: number,
    array: ArrayLike<number>,
    first: number,
    end: number,
  ) => {
    if (walk.renamedCount + end - first > walk.renamed.length) {
      const grown = new Int32Array(2 * (walk.renamedCount + end - first));
      grown.set(walk.renamed);
      walk.renamed = grown;
    }
    const renamed = walk.renamed;
    let offset = walk.renamedCount;
    let isEveryUnmoved = true;
    for (let index = first; index < end; index++) {
      const target = array[index];
      const targetNumber = reach(target);
      if (target > 0) {
        if (targetNumber !== target) isEveryUnmoved = false;
        renamed[offset++] = targetNumber;
      } else {
        if (targetNumber !== -target) isEveryUnmoved = false;
        renamed[offset++] = -targetNumber;
      }
    }
    walk.starts[number] = walk.renamedCount;
    walk.ends[number] = offset;
    walk.renamedCount = offset;
    return isEveryUnmoved ? EDGES_UNMOVED : 0;
  };
  const walkedLocations = new Map<number, number[] | undefined>();
  const refs: number[] = [];
  const nodeLocations: number[] = [];
  const path: Path = { steps: [], located: nodeLocations };
  const weakNodes: number[] = [];
  let isMainWalk = reused === undefined;
  const walkNode = (node: number, number: number) => {
    const walk = node > 0 ? objectWalk : environmentWalk;
    const page = getPage(node);
    let isWeakMap = false;
    let isWeak = false;
    let flags = 0;
    if (page === undefined) {
      refs.length = 0;
      realm.foundClock = false;
      if (node < 0) environmentRefs(getEnvironment(-node), realm, refs, path);
      else {
        const object = getObject(node);
        objectRefs(object, realm, refs, path);
        const objectClass = getString(object, FIELDS.class);
        isWeakMap = objectClass === "weakMap";
        isWeak = WEAK_CLASSES.has(objectClass);
        if (!realm.foundClock) {
          if (CLOCK_DATA_CLASSES.has(objectClass)) {
            if (hasClockValue(get(get(object, FIELDS.slots), FIELDS.data))) realm.foundClock = true;
          } else if (isWeakMap) {
            const data = toFiniteFunction(get(get(object, FIELDS.slots), FIELDS.weakMapData));
            const range = data.range;
            for (let index = 0; index < range.length; index++) {
              if (hasClockValue(range[index])) {
                realm.foundClock = true;
                break;
              }
            }
          }
        }
      }
      walkedLocations.set(node, sortLocated(nodeLocations));
      nodeLocations.length = 0;
      flags =
        BY_RECORD |
        reachEdges(walk, number, refs, 0, refs.length) |
        (realm.foundClock ? HAS_CLOCK : 0);
    } else {
      const slot = getSlot(node);
      const edgeStart = EDGE_STARTS + slot;
      flags =
        reachEdges(walk, number, page.edges, page.edges[edgeStart], page.edges[edgeStart + 1]) |
        (hasSlotBit(page.edges, CLOCK_BITS, slot) ? HAS_CLOCK : 0);
      isWeakMap = hasSlotBit(page.edges, WEAK_MAP_BITS, slot);
      isWeak = node > 0 && hasSlotBit(page.edges, WEAK_CLASS_BITS, slot);
    }
    if (isWeak && isMainWalk) weakNodes.push(number);
    const isInPlace = (flags & EDGES_UNMOVED) !== 0 && (node > 0 ? node : -node) === number;
    walk.flags[number] = flags | (isInPlace ? IN_PLACE : 0);
    return isWeakMap;
  };
  const collectRoots = (into: number[]) => {
    const templates = toFiniteFunction(get(state, FIELDS.templates));
    for (const entry of templates.domain
      .map((key, position) => ({ key: Number(key), value: templates.range[position] }))
      .sort((left, right) => left.key - right.key))
      objectRef(entry.value, realm, into, rootPath);
    const first = into.length;
    for (const module of getList(get(state, FIELDS.modules)))
      moduleRefs(module, realm, into, rootPath);
    const end = into.length;
    const requiredFiles = required.domain.map(Number);
    for (const file of [
      ...requiredFiles.filter((builtin) => builtin <= 0).sort((left, right) => left - right),
      ...getList(files)
        .map(Number)
        .filter((id) => requiredFiles.includes(id)),
    ])
      objectRef(
        get(required.range[requiredFiles.indexOf(file)], FIELDS.module),
        realm,
        into,
        rootPath,
      );
    maybeRef(get(state, FIELDS.hostHandler), realm, into, rootPath);
    maybeRef(get(state, FIELDS.hostImport), realm, into, rootPath);
    maybeRef(get(state, FIELDS.contextFrame), realm, into, rootPath);
    return { first, end };
  };
  const roots: number[] = [];
  let moduleRefsFirst = 0;
  let moduleRefsEnd = 0;
  if (reused === undefined) {
    for (let environment = 1; environment <= realm.environments; environment++) {
      environmentWalk.nodes[environment] = -environment;
      walkNode(-environment, environment);
    }
    for (const id of changed) {
      objectWalk.nodes[id] = id;
      walkNode(id, id);
    }
    const moduleRange = collectRoots(roots);
    moduleRefsFirst = moduleRange.first;
    moduleRefsEnd = moduleRange.end;
    for (const item of roots) reach(item);
  } else {
    objectCount = reused.log.objectCount;
    environmentCount = reused.log.environmentCount;
    for (const node of reused.written) {
      if (node > 0) objectWalk.nodes[node] = node;
      else environmentWalk.nodes[-node] = node;
      walkNode(node, node > 0 ? node : -node);
    }
    for (let index = 0; index < reused.log.weakMaps.length; index++) {
      weakMaps.push(reused.log.weakMaps[index]);
    }
  }
  let head = 0;
  const walkReached = () => {
    for (; head < order.length; head++) {
      const node = order[head];
      const number = node > 0 ? objectNumbers[node] : environmentNumbers[-node];
      if (walkNode(node, number)) weakMaps.push(node);
    }
  };
  walkReached();
  isMainWalk = false;
  const log: WalkLog =
    reused === undefined
      ? {
          state: undefined,
          realm,
          objectCount,
          environmentCount,
          weakMaps: Int32Array.from(weakMaps, (node) =>
            node <= realm.objects ? node : objectNumbers[node],
          ),
          weakNodes: Int32Array.from(weakNodes),
        }
      : { ...reused.log, state: undefined };
  const getWeakKeyNumber = (key: Value) => {
    if (getString(key, FIELDS.type) !== "object")
      throw createUnkeptError("a weak collection keyed by a symbol");
    const id = getNumber(key, FIELDS.id);
    const number = getObjectNumber(id);
    return id <= realm.objects ? id : number === 0 ? undefined : number;
  };
  if (weakMaps.length > 0) {
    const pending: number[] = [];
    const more: number[] = [];
    const keyNumbers: number[] = [];
    const positions: number[] = [];
    const compareKeys = (left: number, right: number) => keyNumbers[left] - keyNumbers[right];
    for (let nextMap = 0; ;) {
      for (; nextMap < weakMaps.length; nextMap++) pending.push(weakMaps[nextMap]);
      let remaining = 0;
      more.length = 0;
      for (let index = 0; index < pending.length; index++) {
        const node = pending[index];
        const data = toFiniteFunction(get(get(getObject(node), FIELDS.slots), FIELDS.weakMapData));
        let count = 0;
        let previous = 0;
        let isOrdered = true;
        for (let position = 0; position < data.domain.length; position++) {
          const number = getWeakKeyNumber(data.domain[position]);
          if (number === undefined) continue;
          if (previous > number) isOrdered = false;
          previous = number;
          keyNumbers[position] = number;
          positions[count++] = position;
        }
        if (count < data.domain.length) pending[remaining++] = node;
        if (!isOrdered) {
          positions.length = count;
          positions.sort(compareKeys);
        }
        for (let offset = 0; offset < count; offset++) {
          maybeRef(data.range[positions[offset]], realm, more, rootPath);
        }
      }
      pending.length = remaining;
      for (let index = 0; index < more.length; index++) reach(more[index]);
      if (head === order.length) break;
      walkReached();
    }
  }
  let renamingNode = 0;
  const describeDroppedNode = (node: number) => {
    const objectsSize = getNumber(objs, FIELDS.size);
    const environmentsSize = getNumber(envs, FIELDS.size);
    const isInHeap = (target: number) =>
      target > 0 ? target <= objectsSize : -target <= environmentsSize;
    const describe = (target: number) =>
      target < 0
        ? `environment ${-target}`
        : isInHeap(target)
          ? `object ${target} (${getString(getObject(target), FIELDS.class)})`
          : `object ${target}`;
    const parents = new Map<number, number>();
    const queue: number[] = [];
    const visit = (target: number, parent: number) => {
      if (parents.has(target)) return;
      parents.set(target, parent);
      queue.push(target);
    };
    for (let environment = 1; environment <= realm.environments; environment++) {
      visit(-environment, 0);
    }
    const seeds: number[] = [];
    collectChanged(seeds);
    collectRoots(seeds);
    for (const seed of seeds) visit(seed, 0);
    const found: number[] = [];
    for (let head = 0; head < queue.length; head++) {
      const target = queue[head];
      if (!isInHeap(target)) continue;
      found.length = 0;
      if (target > 0) objectRefs(getObject(target), realm, found, rootPath);
      else environmentRefs(getEnvironment(-target), realm, found, rootPath);
      for (const reached of found) visit(reached, target);
    }
    const held: number[] = [];
    const isHeldBy = (collect: (refs: number[]) => void) => {
      held.length = 0;
      collect(held);
      return held.includes(node);
    };
    const getStateHolder = () => {
      const templates = toFiniteFunction(get(state, FIELDS.templates));
      const template = templates.range.findIndex((value) =>
        isHeldBy((refs) => objectRef(value, realm, refs, rootPath)),
      );
      if (template !== -1) return `the state's template ${String(templates.domain[template])}`;
      const entry = required.range.findIndex((value) =>
        isHeldBy((refs) => objectRef(get(value, FIELDS.module), realm, refs, rootPath)),
      );
      if (entry !== -1) return `the state's required entry ${String(required.domain[entry])}`;
      const module = getList(get(state, FIELDS.modules)).findIndex((value) =>
        isHeldBy((refs) => moduleRefs(value, realm, refs, rootPath)),
      );
      if (module !== -1) return `the state's module ${module + 1}`;
      const field = [FIELDS.hostHandler, FIELDS.hostImport, FIELDS.contextFrame].find((name) =>
        isHeldBy((refs) => maybeRef(get(state, name), realm, refs, rootPath)),
      );
      return field === undefined ? "a field of the state" : `the state's ${field.name}`;
    };
    const getPath = (target: number) => {
      if (!parents.has(target)) return "none";
      const steps: string[] = [];
      for (let step = target; step !== 0; step = parents.get(step) ?? 0) steps.push(describe(step));
      return steps.reverse().join(" > ");
    };
    return [
      `A reference to a dropped node: ${describe(node)}, held by ${renamingNode === 0 ? getStateHolder() : describe(renamingNode)}`,
      `realm: ${realm.objects} objects, ${realm.environments} environments`,
      `required: ${required.domain.map(String).join(", ")}`,
      `file ids: ${getList(files).map(String).join(", ")}`,
      `numbered: ${objectCount} objects, ${environmentCount} environments`,
      `walk: ${reused === undefined ? "full" : "reused"}`,
      `path to the holder: ${renamingNode === 0 ? "a root" : getPath(renamingNode)}`,
      `path to the node: ${getPath(node)}`,
    ].join("\n");
  };
  const getNew = (node: number) => {
    const number = node > 0 ? getObjectNumber(node) : getEnvironmentNumber(-node);
    if (number === 0) throw new TlaEvaluationError(describeDroppedNode(node));
    return number;
  };
  const realmObjects = realm.objects;
  const renameValue = (value: Value): Value => {
    if (typeof value === "object" && value.kind === "Function") {
      const shape = value.shape > 0 ? value.shape : getShape(value);
      if (shape > 0) {
        if (shape === cachedTypedShape || shape === cachedTypeOnlyShape) return value;
        if (shape === cachedObjRefShape) {
          const range = value.range;
          if (range[cachedObjRefTypeIdx] === "object") {
            const id = range[cachedObjRefIdIdx];
            if (typeof id !== "number") throw new TlaEvaluationError("id isn't a number");
            return id <= realmObjects ? value : renameRef(value, getNew(id));
          }
          return value;
        }
      }
      const typeSlot = shape > 0 ? FIELDS.type.slots[shape] : findFieldIndex(value.domain, "type");
      if (typeSlot >= 0) {
        const range = value.range;
        const typeVal = range[typeSlot];
        if (typeVal === "object") {
          const idSlot = shape > 0 ? FIELDS.id.slots[shape] : findFieldIndex(value.domain, "id");
          if (shape > 0 && idSlot >= 0 && range.length === 2) {
            cachedObjRefShape = shape;
            cachedObjRefTypeIdx = typeSlot;
            cachedObjRefIdIdx = idSlot;
          }
          const id = idSlot >= 0 ? range[idSlot] : getNumber(value, FIELDS.id);
          if (typeof id !== "number") throw new TlaEvaluationError("id isn't a number");
          return id <= realmObjects ? value : renameRef(value, getNew(id));
        }
        if (typeof typeVal === "string") return value;
      }
    }
    if (getString(value, FIELDS.type) !== "object") return value;
    const id = getNumber(value, FIELDS.id);
    return id <= realmObjects ? value : renameRef(value, getNew(id));
  };
  const renameMaybe = (value: Value): Value => {
    if (typeof value === "object") {
      if (value.kind === "Function") {
        const shape = value.shape > 0 ? value.shape : getShape(value);
        if (shape > 0) {
          if (shape === cachedTypedShape || shape === cachedTypeOnlyShape) return value;
          if (shape === cachedObjRefShape) {
            const range = value.range;
            if (range[cachedObjRefTypeIdx] === "object") {
              const id = range[cachedObjRefIdIdx];
              if (typeof id !== "number") throw new TlaEvaluationError("id isn't a number");
              return id <= realmObjects ? value : renameRef(value, getNew(id));
            }
            return value;
          }
        }
        const typeSlot =
          shape > 0 ? FIELDS.type.slots[shape] : findFieldIndex(value.domain, "type");
        if (typeSlot >= 0) {
          const range = value.range;
          const typeVal = range[typeSlot];
          if (typeVal === "object") {
            const idSlot = shape > 0 ? FIELDS.id.slots[shape] : findFieldIndex(value.domain, "id");
            if (shape > 0 && idSlot >= 0 && range.length === 2) {
              cachedObjRefShape = shape;
              cachedObjRefTypeIdx = typeSlot;
              cachedObjRefIdIdx = idSlot;
            }
            const id = idSlot >= 0 ? range[idSlot] : getNumber(value, FIELDS.id);
            if (typeof id !== "number") throw new TlaEvaluationError("id isn't a number");
            return id <= realmObjects ? value : renameRef(value, getNew(id));
          }
          if (typeof typeVal === "string") return value;
        }
      } else if (
        value.kind === "ModelValue" &&
        (value.name === "Absent" || value.name === "Empty")
      ) {
        return value;
      }
    }
    return isAbsentOrEmpty(value) ? value : renameValue(value);
  };
  const renameEnvironment = (environment: Value) =>
    typeof environment === "number" && environment > realm.environments
      ? getNew(-environment)
      : environment;
  const renameValues = (list: Value) =>
    isPlainOf(list, "tuple") && list.range.length === 0 ? list : mapTuple(list, renameMaybe);
  let suspendedChanges: SuspendedChanges | undefined;
  const getSuspendedChanges = () =>
    (suspendedChanges ??= createSuspendedChanges(
      realm,
      renameValue,
      renameMaybe,
      renameEnvironment,
      renameValues,
    ));
  const renameDescriptor = (descriptor: Value) => {
    const fn = toFiniteFunction(descriptor);
    const shape = fn.shape > 0 ? fn.shape : getShape(fn);
    const range = fn.range;
    let valSlot: number;
    let getSlot: number;
    let setSlot: number;
    if (shape > 0 && shape === cachedDescShape) {
      valSlot = cachedDescValIdx;
      getSlot = cachedDescGetIdx;
      setSlot = cachedDescSetIdx;
    } else {
      valSlot = shape > 0 ? FIELDS.value.slots[shape] : findFieldIndex(fn.domain, "value");
      getSlot = shape > 0 ? FIELDS.get.slots[shape] : findFieldIndex(fn.domain, "get");
      setSlot = shape > 0 ? FIELDS.set.slots[shape] : findFieldIndex(fn.domain, "set");
      if (shape > 0 && valSlot >= 0 && getSlot >= 0 && setSlot >= 0) {
        cachedDescShape = shape;
        cachedDescValIdx = valSlot;
        cachedDescGetIdx = getSlot;
        cachedDescSetIdx = setSlot;
      }
    }
    let changed: Value[] | undefined;
    if (valSlot >= 0) {
      const old = range[valSlot];
      const next = renameMaybe(old);
      if (next !== old) {
        changed = range.slice();
        changed[valSlot] = next;
      }
    }
    if (getSlot >= 0) {
      const old = range[getSlot];
      if (
        typeof old !== "object" ||
        old.kind !== "ModelValue" ||
        (old.name !== "Absent" && old.name !== "Empty")
      ) {
        const next = renameMaybe(old);
        if (next !== old) {
          changed ??= range.slice();
          changed[getSlot] = next;
        }
      }
    }
    if (setSlot >= 0) {
      const old = range[setSlot];
      if (
        typeof old !== "object" ||
        old.kind !== "ModelValue" ||
        (old.name !== "Absent" && old.name !== "Empty")
      ) {
        const next = renameMaybe(old);
        if (next !== old) {
          changed ??= range.slice();
          changed[setSlot] = next;
        }
      }
    }
    return changed === undefined && fn.writtenKeys === undefined
      ? fn
      : createChangedFunction(fn, changed ?? range.slice());
  };
  const initFieldChanges: readonly FieldChange[] = [
    [FIELDS.init, renameMaybe],
    [FIELDS.initializers, renameValues],
  ];
  const renameElement = (element: Value) => {
    const renamed = renameDescriptor(element);
    return hasField(element, FIELDS.init) ? exceptByFields(renamed, initFieldChanges) : renamed;
  };
  const renameElements = (list: Value) =>
    isPlainOf(list, "tuple") && list.range.length === 0 ? list : mapTuple(list, renameElement);
  const renameInitializers = (inner: Value) =>
    isModelValue(inner, "Empty") ? inner : renameValues(inner);
  const plainFieldChanges: readonly FieldChange[] = [
    [FIELDS.initializers, renameValues],
    [TRACE_FIELD, (trace: Value) => toRecord(trace, [["dropped", true]])],
  ];
  const fromAsyncChanges = Object.fromEntries(
    FROM_ASYNC_VALUE_SLOTS.map((field) => [field.name, renameMaybe]),
  );
  const finallyChanges = { onFinally: renameValue, c: renameValue };
  const intlChanges = Object.fromEntries(INTL_SLOTS.map((field) => [field.name, renameMaybe]));
  const functionFieldChanges: readonly FieldChange[] = [
    [FIELDS.env, renameEnvironment],
    [FIELDS.home, renameMaybe],
    [FIELDS.fields, renameElements],
    [FIELDS.privateMethods, renameElements],
    [FIELDS.initializers, renameInitializers],
  ];
  const boundFieldChanges: readonly FieldChange[] = [
    [FIELDS.target, renameValue],
    [FIELDS.this, renameMaybe],
    [FIELDS.args, renameValues],
  ];
  const proxyFieldChanges: readonly FieldChange[] = [
    [FIELDS.target, renameMaybe],
    [FIELDS.handler, renameMaybe],
  ];
  const getDroppedBefore = (iterator: Value) => {
    const slots = get(iterator, FIELDS.slots);
    const collection = get(slots, FIELDS.collection);
    if (getString(collection, FIELDS.type) !== "object") return 0;
    const entries = getList(
      get(
        get(getObject(getNumber(collection, FIELDS.id)), FIELDS.slots),
        getString(iterator, FIELDS.class) === "mapIterator" ? FIELDS.mapData : FIELDS.setData,
      ),
    );
    const index = getNumber(slots, FIELDS.index);
    let dropped = 0;
    for (let position = 0; position < index; position++) {
      if (isModelValue(entries[position], "Empty")) dropped++;
    }
    return dropped;
  };
  const renameSlots = (object: Value) => {
    const objectClass = getString(object, FIELDS.class);
    const slots = get(object, FIELDS.slots);
    if (PLAIN_CLASSES.has(objectClass)) {
      const slotsFn = toFiniteFunction(slots);
      if (slotsFn.domain.length === 0 && slotsFn.writtenKeys === undefined) return slotsFn;
      return exceptByFields(slotsFn, plainFieldChanges);
    }
    if (VIEW_CLASSES.has(objectClass)) return exceptField1(slots, FIELDS.buffer, renameMaybe);
    if (INTL_CLASSES.has(objectClass)) return except(slots, intlChanges);
    switch (objectClass) {
      case "function":
        return exceptByFields(slots, functionFieldChanges);
      case "bound":
        return exceptByFields(slots, boundFieldChanges);
      case "map":
        return except(slots, {
          mapData: (inner) =>
            toTuple(
              inner,
              getList(inner)
                .filter((entry) => !isModelValue(entry, "Empty"))
                .map((entry) =>
                  toRecord(entry, [
                    ["key", renameMaybe(get(entry, FIELDS.key))],
                    ["value", renameMaybe(get(entry, FIELDS.value))],
                  ]),
                ),
            ),
        });
      case "set":
        return except(slots, {
          setData: (inner) =>
            toTuple(
              inner,
              getList(inner)
                .filter((entry) => !isModelValue(entry, "Empty"))
                .map(renameMaybe),
            ),
        });
      case "weakMap":
        return except(slots, {
          weakMapData: (inner) => {
            const data = toFiniteFunction(inner);
            const domain: Value[] = [];
            const range: Value[] = [];
            let isOrderKept = true;
            for (let position = 0; position < data.domain.length; position++) {
              const key = data.domain[position];
              const keyNumber = getWeakKeyNumber(key);
              if (keyNumber === undefined) continue;
              if (keyNumber !== getNumber(key, FIELDS.id)) isOrderKept = false;
              domain.push(renameValue(key));
              range.push(renameMaybe(data.range[position]));
            }
            return isOrderKept
              ? createSortedFunction(domain, range)
              : createFunction(
                  domain.map((key, position): [Value, Value] => [key, range[position]]),
                );
          },
        });
      case "weakRef":
        return except(slots, {
          weakRefTarget: (target) => {
            if (getWeakKeyNumber(target) === undefined)
              throw createUnkeptError("a WeakRef whose target nothing else reaches");
            return renameValue(target);
          },
        });
      case "finalizationRegistry":
        return except(slots, { cleanupCallback: renameValue });
      case "weakSet":
        return except(slots, {
          weakSetData: (inner) =>
            createSet(
              toFiniteSet(inner)
                .elements.filter((key) => getWeakKeyNumber(key) !== undefined)
                .map(renameValue),
            ),
        });
      case "arrayIterator":
        return except(slots, { iterated: renameMaybe });
      case "asyncFromSync":
        return except(slots, getSuspendedChanges().asyncFromSync);
      case "stringIterator":
        return slots;
      case "mapIterator":
      case "setIterator":
        return except(slots, {
          collection: renameValue,
          index: () => getNumber(slots, FIELDS.index) - getDroppedBefore(object),
        });
      case "regexpStringIterator":
        return except(slots, { r: renameValue });
      case "forInIterator":
        return except(slots, { object: renameValue });
      case "wrapForValidIterator":
        return except(slots, getSuspendedChanges().wrapForValidIterator);
      case "iteratorHelper":
        return except(
          slots,
          getString(slots, FIELDS.kind) === "concat"
            ? getSuspendedChanges().concatHelper
            : getSuspendedChanges().helper,
        );
      case "promise":
        return getString(slots, FIELDS.state) === "pending"
          ? except(slots, getSuspendedChanges().pendingPromise)
          : except(slots, { result: renameMaybe });
      case "generator":
      case "asyncGenerator":
        return except(slots, getSuspendedChanges().generator);
      case "cell":
        if (hasField(slots, FIELDS.values)) return except(slots, { values: renameValues });
        if (hasField(slots, FIELDS.onFulfilled)) return except(slots, fromAsyncChanges);
        return hasField(slots, FIELDS.called) ? slots : mapRange(slots, renameMaybe);
      case "builtin": {
        const builtinKind = getBuiltinKind(slots);
        if (builtinKind === BUILTIN_KIND_DEFAULT_CONSTRUCTOR && hasField(slots, FIELDS.fields)) {
          return except(slots, {
            fields: renameElements,
            privateMethods: renameElements,
            initializers: renameInitializers,
          });
        }
        if (builtinKind === BUILTIN_KIND_OBJECT_DATA) return except(slots, { data: renameValue });
        if (builtinKind === BUILTIN_KIND_ASYNC_RESOURCE) {
          return except(slots, {
            data: (data) => except(data, { run: renameValue, destroy: renameValue }),
          });
        }
        if (builtinKind === BUILTIN_KIND_AWAIT) {
          return except(slots, {
            data: (data) => except(data, getSuspendedChanges().awaitData),
          });
        }
        if (builtinKind === BUILTIN_KIND_COMBINATOR_ELEMENT) {
          return except(slots, {
            data: (data) => except(data, getSuspendedChanges().combinatorElementData),
          });
        }
        if (builtinKind === BUILTIN_KIND_FINALLY) {
          return except(slots, { data: (data) => except(data, finallyChanges) });
        }
        if (builtinKind === BUILTIN_KIND_ASYNC_FROM_SYNC_CLOSE) {
          return except(slots, getSuspendedChanges().asyncFromSyncClose);
        }
        return slots;
      }
      default:
        return exceptByFields(slots, proxyFieldChanges);
    }
  };
  const renameProps = (props: Value) => {
    const buckets = toFiniteFunction(props);
    let range: Value[] | undefined;
    let isEmptied = false;
    for (let position = 0; position < buckets.range.length; position++) {
      const bucket = buckets.range[position];
      if (toFiniteFunction(bucket).domain.length === 0) {
        isEmptied = true;
        continue;
      }
      const renamed = mapRange(bucket, renameDescriptor);
      if (renamed === bucket) continue;
      range ??= buckets.range.slice();
      range[position] = renamed;
    }
    if (!isEmptied) {
      return range === undefined && buckets.writtenKeys === undefined
        ? buckets
        : createChangedFunction(buckets, range ?? buckets.range.slice());
    }
    isEveryPositionKept = false;
    const renamedBuckets = range ?? buckets.range;
    const keys: Value[] = [];
    const kept: Value[] = [];
    for (let position = 0; position < renamedBuckets.length; position++) {
      if (toFiniteFunction(renamedBuckets[position]).domain.length === 0) continue;
      keys.push(buckets.domain[position]);
      kept.push(renamedBuckets[position]);
    }
    return setFunctionClass(createSortedFunction(keys, kept), buckets.functionClass);
  };
  const objectFieldChanges: readonly FieldChange[] = [
    [FIELDS.proto, renameMaybe],
    [FIELDS.props, renameProps],
    [FIELDS.privs, renameElements],
    [FIELDS.slots, (_slots: Value, object: Value) => renameSlots(object)],
  ];
  const renameObject = (object: Value) => exceptByFields(object, objectFieldChanges);
  const renameBinding = (binding: Value) => exceptField1(binding, FIELDS.value, renameMaybe);
  const renameBindings = (bindings: Value) => mapRange(bindings, renameBinding);
  const declarativeFieldChanges: readonly FieldChange[] = [
    [FIELDS.outer, renameEnvironment],
    [FIELDS.b, renameBindings],
  ];
  const functionEnvironmentFieldChanges: readonly FieldChange[] = [
    [FIELDS.outer, renameEnvironment],
    [FIELDS.b, renameBindings],
    [FIELDS.this, renameMaybe],
    [FIELDS.fn, renameValue],
    [FIELDS.newTarget, renameMaybe],
  ];
  const objectEnvironmentFieldChanges: readonly FieldChange[] = [
    [FIELDS.outer, renameEnvironment],
    [FIELDS.obj, renameValue],
  ];
  const globalFieldChanges: readonly FieldChange[] = [
    [FIELDS.outer, renameEnvironment],
    [FIELDS.this, renameMaybe],
  ];
  const renameEnvironmentRecord = (environment: Value) => {
    const kind = getString(environment, FIELDS.kind);
    return exceptByFields(
      environment,
      kind === "declarative" || kind === "catch" || kind === "module"
        ? declarativeFieldChanges
        : kind === "function"
          ? functionEnvironmentFieldChanges
          : kind === "object"
            ? objectEnvironmentFieldChanges
            : globalFieldChanges,
    );
  };
  let pageScratch = new Int32Array(EDGE_NODES + 4 * PAGE_SIZE);
  let pageAt = EDGE_NODES;
  const getLocated = (node: number, isByRecord: boolean, page: CanonicalPage | undefined) =>
    isByRecord ? walkedLocations.get(node) : page?.locations[getSlot(node)];
  const reserveScratch = (length: number) => {
    if (pageAt + length <= pageScratch.length) return;
    const grown = new Int32Array(2 * (pageAt + length));
    grown.set(pageScratch);
    pageScratch = grown;
  };
  const planLevels = createPlanLevels();
  let isEveryPositionKept = true;
  const getRecord = (node: number) => (node > 0 ? getObject(node) : getEnvironment(-node));
  const keepSlot = (
    node: number,
    page: CanonicalPage | undefined,
    slots: Slots,
    isInPlace: boolean,
  ) => {
    if (page === undefined) {
      const record = getRecord(node);
      const hash = ensureValueHashAndFingerprint(record);
      pushSlot(slots, record, record, undefined, hash, getFingerprintOf(record, hash), isInPlace);
      return;
    }
    const slot = getSlot(node);
    pushSlot(
      slots,
      page.records[slot],
      page.sources[slot],
      page.plans[slot],
      page.hashes[slot],
      page.fingerprints[slot],
      isInPlace,
    );
  };
  const makeLater = (
    source: Value,
    located: number[] | Int32Array | undefined,
    plan: Int32Array | undefined,
    slots: Slots,
  ) => {
    const hash = plan === undefined ? ensureValueHashAndFingerprint(source) : plan[0];
    if (located === undefined || isUnfingerprintableHash(hash)) {
      pushSlot(slots, undefined, source, plan, hash, getFingerprintOf(source, hash), false);
      return;
    }
    const sourcePlan = plan ?? createSlotPlan(source, hash, located);
    const start = pageScratch[EDGE_STARTS + slots.count];
    computeMadeKeys(planLevels, pageScratch, start, sourcePlan);
    pushSlot(
      slots,
      undefined,
      source,
      sourcePlan,
      planLevels.lastHash,
      planLevels.lastFingerprint,
      false,
    );
  };
  const isWeakUnmoved = (record: Value) => {
    const slots = get(record, FIELDS.slots);
    const isKeyUnmoved = (key: Value) => getWeakKeyNumber(key) === getNumber(key, FIELDS.id);
    const objectClass = getString(record, FIELDS.class);
    if (objectClass === "mapIterator" || objectClass === "setIterator") {
      return getDroppedBefore(record) === 0;
    }
    if (objectClass === "weakRef") return isKeyUnmoved(get(slots, FIELDS.weakRefTarget));
    if (objectClass === "weakSet") {
      return toFiniteSet(get(slots, FIELDS.weakSetData)).elements.every(isKeyUnmoved);
    }
    const data = toFiniteFunction(get(slots, FIELDS.weakMapData));
    return data.domain.every(
      (key, position) =>
        isKeyUnmoved(key) && renameMaybe(data.range[position]) === data.range[position],
    );
  };
  const getKeptWeakMap = (node: number) => {
    if (reused === undefined || isWeakRegionMoved || node > reused.fromObjectSize) return undefined;
    const record = getObject(node);
    const fromRecord = reused.getFromObject(node);
    if (get(record, FIELDS.class) !== "weakMap" || !isSameBut(fromRecord, record, "weakMapData")) {
      return undefined;
    }
    const data = toFiniteFunction(get(get(record, FIELDS.slots), FIELDS.weakMapData));
    const fromData = toFiniteFunction(get(get(fromRecord, FIELDS.slots), FIELDS.weakMapData));
    let fromIndex = 0;
    for (let position = 0; position < data.domain.length; position++) {
      const key = data.domain[position];
      if (fromIndex < fromData.domain.length && fromData.domain[fromIndex] === key) {
        if (fromData.range[fromIndex] !== data.range[position]) return undefined;
        fromIndex++;
      } else if (getWeakKeyNumber(key) !== undefined) return undefined;
    }
    return fromIndex === fromData.domain.length ? fromRecord : undefined;
  };
  const rename = (
    node: number,
    number: number,
    flags: number,
    page: CanonicalPage | undefined,
    renameRecord: (inner: Value) => FunctionValue,
    slots: Slots,
  ) => {
    renamingNode = node;
    const isInPlace = (node > 0 ? node : -node) === number;
    const slot = getSlot(node);
    const isEveryEdgeUnmoved = (flags & EDGES_UNMOVED) !== 0;
    const keptWeakMap = page === undefined && node > 0 ? getKeptWeakMap(node) : undefined;
    if (keptWeakMap !== undefined) {
      const weakMapHash = getValueHash(keptWeakMap);
      pushSlot(
        slots,
        keptWeakMap,
        keptWeakMap,
        undefined,
        weakMapHash,
        getFingerprintOf(keptWeakMap, weakMapHash),
        isInPlace,
      );
      return;
    }
    if (page !== undefined && page.records[slot] === undefined) {
      if (isEveryEdgeUnmoved) return keepSlot(node, page, slots, isInPlace);
      return makeLater(page.sources[slot], page.locations[slot], page.plans[slot], slots);
    }
    const record = page === undefined ? getRecord(node) : getPageRecord(page, slot);
    const isCanonicalRecord = isIncremental && (page !== undefined || isCanonical(record));
    const objectClass =
      isCanonicalRecord && node > 0 && page === undefined ? getString(record, FIELDS.class) : "";
    const isWeak =
      page === undefined
        ? WEAK_CLASSES.has(objectClass)
        : hasSlotBit(page.edges, WEAK_CLASS_BITS, slot);
    const isKept = isCanonicalRecord && !isWeak;
    if (isCanonicalRecord && isEveryEdgeUnmoved && (!isWeak || isWeakUnmoved(record))) {
      return keepSlot(node, page, slots, isInPlace);
    }
    const isEntry =
      page === undefined
        ? ENTRY_CLASSES.has(objectClass)
        : hasSlotBit(page.edges, ENTRY_CLASS_BITS, slot);
    const located =
      isKept && !isEntry ? getLocated(node, (flags & BY_RECORD) !== 0, page) : undefined;
    if (located !== undefined) {
      return page === undefined
        ? makeLater(record, located, undefined, slots)
        : makeLater(page.sources[slot], located, page.plans[slot], slots);
    }
    isEveryPositionKept = true;
    const renamed = markCanonical(renameRecord(record));
    if (!isEveryPositionKept) walkedLocations.set(node, undefined);
    const hash = ensureValueHashAndFingerprint(renamed);
    pushSlot(slots, renamed, renamed, undefined, hash, getFingerprintOf(renamed, hash), false);
  };
  const isPageInPlace = (walk: HeapWalk, first: number, count: number, previous: CanonicalPage) => {
    const isRealmPage =
      previous.edges[0] === realm.objects && previous.edges[1] === realm.environments;
    for (let slot = 0; slot < count; slot++) {
      const number = first + slot + 1;
      if (walk.nodes[number] === 0) {
        const kept = previous.records[slot];
        if (
          reused !== undefined &&
          walk === objectWalk &&
          kept !== undefined &&
          hasSlotBit(previous.edges, WEAK_CLASS_BITS, slot) &&
          !isWeakUnmoved(kept)
        ) {
          return false;
        }
        continue;
      }
      if (!isRealmPage || (walk.flags[number] & IN_PLACE) === 0) return false;
      const record = previous.records[slot];
      if (
        record !== undefined &&
        hasSlotBit(previous.edges, WEAK_CLASS_BITS, slot) &&
        !isWeakUnmoved(record)
      ) {
        return false;
      }
    }
    return true;
  };
  const renameHeap = (
    walk: HeapWalk,
    size: number,
    renameRecord: (inner: Value) => FunctionValue,
    pagesBefore: Value[],
    bound: number,
    touched: Uint8Array,
  ) =>
    Array.from({ length: Math.ceil(size / PAGE_SIZE) }, (_value, page) => {
      const first = page * PAGE_SIZE;
      const count = Math.min(PAGE_SIZE, size - first);
      const previous = pagesBefore[page];
      if (
        reused !== undefined &&
        first + count <= bound &&
        touched[page] !== 1 &&
        isCanonicalPage(previous) &&
        previous.writtenSlots === undefined &&
        previous.domain.length === count
      ) {
        return previous;
      }
      const isPrevious =
        isIncremental &&
        isCanonicalPage(previous) &&
        previous.writtenSlots === undefined &&
        previous.domain.length === count;
      if (isPrevious && isPageInPlace(walk, first, count, previous)) return previous;
      const slots = createSlots(count);
      pageAt = EDGE_NODES;
      pageScratch.fill(0, 0, EDGE_STARTS);
      pageScratch[0] = realm.objects;
      pageScratch[1] = realm.environments;
      // eslint-disable-next-line unicorn/no-new-array
      const locations = new Array<number[] | Int32Array | undefined>(count);
      const fromPage =
        reused === undefined
          ? undefined
          : (walk === objectWalk ? reused.fromObjectPages : reused.fromEnvironmentPages)[page];
      const keptPage = fromPage !== undefined && isCanonicalPage(fromPage) ? fromPage : undefined;
      for (let slot = 0; slot < count; slot++) {
        const number = first + slot + 1;
        const isWalked = walk.nodes[number] !== 0;
        const node = isWalked ? walk.nodes[number] : walk === objectWalk ? number : -number;
        const nodePage = getPage(node);
        const isKeptPage = !isWalked && keptPage !== undefined;
        if (isKeptPage && !hasSlotBit(keptPage.edges, WEAK_CLASS_BITS, slot)) {
          let end = slot + 1;
          while (
            end < count &&
            walk.nodes[first + end + 1] === 0 &&
            !hasSlotBit(keptPage.edges, WEAK_CLASS_BITS, end) &&
            getPage(walk === objectWalk ? first + end + 1 : -first - end - 1) === nodePage
          ) {
            end++;
          }
          const keptFirst = keptPage.edges[EDGE_STARTS + slot];
          const keptEnd = keptPage.edges[EDGE_STARTS + end];
          reserveScratch(keptEnd - keptFirst);
          for (let kept = slot; kept < end; kept++) {
            pageScratch[EDGE_STARTS + kept] =
              pageAt + keptPage.edges[EDGE_STARTS + kept] - keptFirst;
            locations[kept] = keptPage.locations[kept];
          }
          for (let index = keptFirst; index < keptEnd; index++) {
            pageScratch[pageAt++] = keptPage.edges[index];
          }
          keepSlots(slots, keptPage, slot, end);
          if (walk === objectWalk) {
            if (nodePage === undefined) {
              for (let kept = slot; kept < end; kept++) {
                setClassBits(pageScratch, slots.sources[kept], kept);
              }
              copySingleBitRange(pageScratch, keptPage.edges, CLOCK_BITS, slot, end);
            } else copySlotBits(pageScratch, nodePage.edges, slot, end);
          } else {
            copySingleBitRange(pageScratch, (nodePage ?? keptPage).edges, CLOCK_BITS, slot, end);
          }
          slot = end - 1;
          continue;
        }
        const flags = walk.flags[number];
        const edgeEnd = walk.ends[number];
        reserveScratch(edgeEnd - walk.starts[number]);
        pageScratch[EDGE_STARTS + slot] = pageAt;
        if (isKeptPage) {
          const nodeSlot = getSlot(node);
          const keptFirst = keptPage.edges[EDGE_STARTS + nodeSlot];
          const keptEnd = keptPage.edges[EDGE_STARTS + nodeSlot + 1];
          reserveScratch(keptEnd - keptFirst);
          for (let index = keptFirst; index < keptEnd; index++) {
            pageScratch[pageAt++] = keptPage.edges[index];
          }
          rename(node, number, EDGES_UNMOVED, keptPage, renameRecord, slots);
        } else {
          for (let index = walk.starts[number]; index < edgeEnd; index++) {
            pageScratch[pageAt++] = walk.renamed[index];
          }
          if (!isWalked) keepSlot(node, nodePage, slots, true);
          else rename(node, number, flags, nodePage, renameRecord, slots);
        }
        locations[slot] = getLocated(
          node,
          (flags & BY_RECORD) !== 0,
          isKeptPage ? keptPage : nodePage,
        );
        if (isWalked) {
          if ((flags & HAS_CLOCK) !== 0) setSlotBit(pageScratch, CLOCK_BITS, slot);
        } else if (isKeptPage) {
          if (hasSlotBit(keptPage.edges, CLOCK_BITS, getSlot(node))) {
            setSlotBit(pageScratch, CLOCK_BITS, slot);
          }
        } else if (nodePage !== undefined) {
          if (hasSlotBit(nodePage.edges, CLOCK_BITS, getSlot(node))) {
            setSlotBit(pageScratch, CLOCK_BITS, slot);
          }
        } else if (walk === environmentWalk && hasClockInEnvironment(slots.sources[slot])) {
          setSlotBit(pageScratch, CLOCK_BITS, slot);
        }
        if (walk !== objectWalk) continue;
        if (nodePage === undefined) {
          setClassBits(pageScratch, slots.sources[slot], slot);
          continue;
        }
        const nodeSlot = getSlot(node);
        for (let bits = PROMISE_BITS; bits < CLOCK_BITS; bits += PAGE_SIZE / 32) {
          if (hasSlotBit(nodePage.edges, bits, nodeSlot)) setSlotBit(pageScratch, bits, slot);
        }
      }
      const offset = pageAt;
      let isKept = isPrevious;
      for (let slot = 0; isKept && slot < count; slot++) isKept = slots.isInPlace[slot] === 1;
      if (isKept) return previous;
      for (let slot = count; slot <= PAGE_SIZE; slot++) pageScratch[EDGE_STARTS + slot] = offset;
      if (walk === objectWalk) {
        for (let index = 0; index < weakMaps.length; index++) {
          const slot = getObjectNumber(weakMaps[index]) - 1 - first;
          if (slot >= 0 && slot < count) setSlotBit(pageScratch, WEAK_MAP_BITS, slot);
        }
      }
      const made = new CanonicalPage(
        pageScratch.slice(0, offset),
        locations,
        slots.plans,
        slots.sources,
        slots.records,
        slots.hashes,
        slots.fingerprints,
        0,
        makeRecord,
        undefined,
      );
      made.hash = getPageHash(made);
      return made;
    });
  const objectSize = realm.objects + objectCount;
  const environmentSize = realm.environments + environmentCount;
  const touchedObjectPages = new Uint8Array(Math.ceil(objectSize / PAGE_SIZE));
  const touchedEnvironmentPages = new Uint8Array(Math.ceil(environmentSize / PAGE_SIZE));
  if (reused !== undefined) {
    for (const node of reused.written) {
      if (node > 0) touchedObjectPages[(node - 1) >> PAGE_BITS] = 1;
      else touchedEnvironmentPages[(-node - 1) >> PAGE_BITS] = 1;
    }
    for (let index = 0; index < log.weakNodes.length; index++) {
      const number = log.weakNodes[index];
      renamingNode = number;
      if (!isWeakUnmoved(getObject(number))) touchedObjectPages[(number - 1) >> PAGE_BITS] = 1;
    }
  }
  const madeObjectPages = renameHeap(
    objectWalk,
    objectSize,
    renameObject,
    pages,
    objectBound,
    touchedObjectPages,
  );
  const madeEnvironmentPages = renameHeap(
    environmentWalk,
    environmentSize,
    renameEnvironmentRecord,
    environmentPages,
    environmentBound,
    touchedEnvironmentPages,
  );
  renamingNode = 0;
  let isEveryModuleRefKept = true;
  for (let index = moduleRefsFirst; isEveryModuleRefKept && index < moduleRefsEnd; index++) {
    const target = roots[index];
    isEveryModuleRefKept = getNew(target) === (target > 0 ? target : -target);
  }
  const canonical = except(state, {
    objs: () => createHeap(objs, objectSize, madeObjectPages),
    envs: () => createHeap(envs, environmentSize, madeEnvironmentPages),
    envsHeld: () => environmentSize,
    templates: (inner) => mapRange(inner, renameValue),
    required: (inner) => mapRange(inner, (entry) => except(entry, { module: renameValue })),
    hostHandler: renameMaybe,
    hostImport: renameMaybe,
    contextFrame: renameMaybe,
    modules: (inner) =>
      isEveryModuleRefKept
        ? inner
        : toTuple(
            inner,
            getList(inner).map((module) =>
              except(module, {
                env: (environment) =>
                  environment === 0 ? environment : renameEnvironment(environment),
                namespace: renameMaybe,
                deferredNamespace: renameMaybe,
                meta: renameMaybe,
                value: renameMaybe,
                moduleSource: renameMaybe,
                error: renameMaybe,
                capability: (capability) =>
                  isModelValue(capability, "Empty")
                    ? capability
                    : toRecord(capability, [
                        ["promise", renameValue(get(capability, FIELDS.promise))],
                        ["resolve", renameMaybe(get(capability, FIELDS.resolve))],
                        ["reject", renameMaybe(get(capability, FIELDS.reject))],
                      ]),
              }),
            ),
          ),
    hoisted: (inner) => {
      const set = toFiniteSet(inner);
      const elements = set.elements
        .filter((pair) => {
          const environment = Number(getList(pair)[0]);
          return environment <= realm.environments || getEnvironmentNumber(environment) !== 0;
        })
        .map((pair) => {
          const innerElements = getList(pair);
          return toTuple(pair, [renameEnvironment(innerElements[0]), innerElements[1]]);
        });
      return set.writtenElements === undefined && isEveryKept(elements, set.elements)
        ? set
        : createSet(elements);
    },
    out: () => new CanonicalOut(toFiniteFunction(createTuple([])), log),
  });
  log.state = canonical;
  if (isIncremental) canonicalCounts[reused === undefined ? "full" : "reused"]++;
  return canonical;
};

const isSameBut = (left: Value, right: Value, slotField: string) => {
  if (!isRecordValue(left) || !isRecordValue(right)) return false;
  if (left.domain.length !== right.domain.length) return false;
  for (let index = 0; index < left.domain.length; index++) {
    if (left.domain[index] !== right.domain[index]) return false;
    if (left.domain[index] !== "slots") {
      if (!valuesEqual(left.range[index], right.range[index])) return false;
      continue;
    }
    const leftSlots = left.range[index];
    const rightSlots = right.range[index];
    if (!isRecordValue(leftSlots) || !isRecordValue(rightSlots)) return false;
    if (leftSlots.domain.length !== rightSlots.domain.length) return false;
    for (let slotIndex = 0; slotIndex < leftSlots.domain.length; slotIndex++) {
      if (leftSlots.domain[slotIndex] !== rightSlots.domain[slotIndex]) return false;
      if (leftSlots.domain[slotIndex] === slotField) continue;
      if (!valuesEqual(leftSlots.range[slotIndex], rightSlots.range[slotIndex])) return false;
    }
  }
  return true;
};

export const isCheckKept = (before: Value, after: Value): boolean | undefined => {
  if (!isRecordValue(before) || !isRecordValue(after)) return undefined;
  if (before.domain.length !== after.domain.length) return false;
  for (let index = 0; index < before.domain.length; index++) {
    const field = before.domain[index];
    if (after.domain[index] !== field) return false;
    if (
      field === "objs" ||
      field === "envs" ||
      field === "envsHeld" ||
      field === "written" ||
      field === "out"
    )
      continue;
    if (!valuesEqual(before.range[index], after.range[index])) return false;
  }
  const mark = get(before, FIELDS.writeMark);
  const objectMark = getNumber(mark, FIELDS.objects);
  const isHeapKept = (
    heap: Field,
    heapMark: number,
    isRecordKept: (record: Value, kept: Value) => boolean,
  ) => {
    const beforeHeap = get(before, heap);
    const afterHeap = get(after, heap);
    if (getNumber(afterHeap, FIELDS.size) < heapMark) return false;
    const beforePages = getList(get(beforeHeap, FIELDS.pages));
    const afterPages = getList(get(afterHeap, FIELDS.pages));
    for (let position = 0; position * PAGE_SIZE < heapMark; position++) {
      const beforePage = beforePages[position];
      const afterPage = afterPages[position];
      if (beforePage === afterPage) continue;
      const count = Math.min(PAGE_SIZE, heapMark - position * PAGE_SIZE);
      const isDerived =
        isCanonicalPage(beforePage) &&
        isCanonicalPage(afterPage) &&
        afterPage.sources === beforePage.sources &&
        beforePage.writtenSlots === undefined;
      if (!isDerived && valuesEqual(beforePage, afterPage)) continue;
      const beforeRecords = isCanonicalPage(beforePage) ? undefined : getList(beforePage);
      const afterRecords = isCanonicalPage(afterPage) ? undefined : getList(afterPage);
      for (let slot = 0; slot < count; slot++) {
        if (isDerived && !isWrittenSlot(afterPage, slot)) continue;
        const beforeRecord = isCanonicalPage(beforePage)
          ? getPageRecord(beforePage, slot)
          : beforeRecords?.[slot];
        const afterRecord = isCanonicalPage(afterPage)
          ? getPageRecord(afterPage, slot)
          : afterRecords?.[slot];
        if (beforeRecord === undefined || afterRecord === undefined) return false;
        if (!isRecordKept(beforeRecord, afterRecord)) return false;
      }
    }
    return true;
  };
  const isNewKey = (key: Value) =>
    isRecordValue(key) &&
    get(key, FIELDS.type) === "object" &&
    getNumber(key, FIELDS.id) > objectMark;
  const isWeakKept = (record: Value, kept: Value) => {
    if (valuesEqual(record, kept)) return true;
    const objectClass = get(record, FIELDS.class);
    if (objectClass === "weakMap") {
      if (!isSameBut(record, kept, "weakMapData")) return false;
      const data = toFiniteFunction(get(get(record, FIELDS.slots), FIELDS.weakMapData));
      const keptData = toFiniteFunction(get(get(kept, FIELDS.slots), FIELDS.weakMapData));
      let position = 0;
      for (let keptIndex = 0; keptIndex < keptData.domain.length; keptIndex++) {
        const key = keptData.domain[keptIndex];
        if (position < data.domain.length && valuesEqual(data.domain[position], key)) {
          if (!valuesEqual(data.range[position], keptData.range[keptIndex])) return false;
          position++;
        } else if (!isNewKey(key)) return false;
      }
      return position === data.domain.length;
    }
    if (objectClass === "weakSet") {
      if (!isSameBut(record, kept, "weakSetData")) return false;
      const data = get(get(record, FIELDS.slots), FIELDS.weakSetData);
      const keptData = get(get(kept, FIELDS.slots), FIELDS.weakSetData);
      return (
        toFiniteSet(data).elements.every((key) => isElementOf(key, keptData)) &&
        toFiniteSet(keptData).elements.every((key) => isElementOf(key, data) || isNewKey(key))
      );
    }
    return false;
  };
  return (
    isHeapKept(FIELDS.envs, getNumber(mark, FIELDS.environments), valuesEqual) &&
    isHeapKept(FIELDS.objs, objectMark, isWeakKept)
  );
};

const noteFallback = (reason: string) => {
  canonicalCounts.fallbacks.set(reason, (canonicalCounts.fallbacks.get(reason) ?? 0) + 1);
  return undefined;
};

export const canonicalCounts = {
  reused: 0,
  full: 0,
  fallbacks: new Map<string, number>(),
  isDifferential: STEP_ENGINE_MODE === "differential",
};

const areSameIntegers = (left: Int32Array, right: Int32Array) =>
  left.length === right.length && left.every((integer, index) => integer === right[index]);

const areSameForms = (left: Value, right: Value) =>
  valuesEqual(left, right) &&
  getValueHash(left) === getValueHash(right) &&
  getFingerprint(left) === getFingerprint(right) &&
  [FIELDS.objs, FIELDS.envs].every((heap) => {
    const rightPages = getList(get(get(right, heap), FIELDS.pages));
    return getList(get(get(left, heap), FIELDS.pages)).every((page, index) => {
      const rightPage = rightPages[index];
      return (
        !isCanonicalPage(page) ||
        !isCanonicalPage(rightPage) ||
        areSameIntegers(page.edges, rightPage.edges)
      );
    });
  });

const getFingerprint = (value: Value) => {
  const fingerprint = new Int32Array(2);
  writeStateFingerprint([value], fingerprint);
  return fingerprint.join();
};

const CLOCK_DATA_CLASSES = new Set(["number", "date"]);

const HOST_SLOTS = FIELDS.host.slots;
const VALUE_SLOTS = FIELDS.value.slots;
const GET_SLOTS = FIELDS.get.slots;
const SET_SLOTS = FIELDS.set.slots;
const PROTO_SLOTS = FIELDS.proto.slots;
const PROPS_SLOTS = FIELDS.props.slots;
const PRIVS_SLOTS = FIELDS.privs.slots;
const CLASS_SLOTS = FIELDS.class.slots;
const SLOTS_SLOTS = FIELDS.slots.slots;
const KIND_SLOTS = FIELDS.kind.slots;
const B_SLOTS = FIELDS.b.slots;

const hasClockValue = (value: Value): boolean => {
  if (typeof value !== "object" || value.kind !== "Function" || value.domain.length < 3) {
    return false;
  }
  const shape = value.shape;
  let hostIndex: number;
  if (shape > 0) {
    hostIndex = HOST_SLOTS[shape];
  } else if (value.functionClass === "tuple") {
    return false;
  } else {
    const resolvedShape = getShape(value);
    hostIndex =
      resolvedShape > 0 ? HOST_SLOTS[resolvedShape] : findFieldIndex(value.domain, "host");
  }
  if (hostIndex === -1 || value.range[hostIndex] !== "clock") return false;
  return getNumber(value, FIELDS.p) !== 0 || getNumber(value, FIELDS.n) !== 0;
};

const clockRef = (value: Value, refs: number[]) => {
  if (typeof value !== "object" || value.kind !== "Function" || value.domain.length < 3) return;
  const shape = value.shape;
  let hostIndex: number;
  if (shape > 0) {
    hostIndex = HOST_SLOTS[shape];
  } else if (value.functionClass === "tuple") {
    return;
  } else {
    const resolvedShape = getShape(value);
    hostIndex =
      resolvedShape > 0 ? HOST_SLOTS[resolvedShape] : findFieldIndex(value.domain, "host");
  }
  if (hostIndex === -1 || value.range[hostIndex] !== "clock") return;
  const positive = getNumber(value, FIELDS.p);
  const negative = getNumber(value, FIELDS.n);
  if (positive !== 0) refs.push(positive);
  if (negative !== 0) refs.push(negative);
};

const CLOCK_SCAN_REFS: number[] = [];

const hasClockInEnvironment = (environment: Value): boolean => {
  CLOCK_SCAN_REFS.length = 0;
  clockEnvironmentRefs(environment, CLOCK_SCAN_REFS);
  const found = CLOCK_SCAN_REFS.length > 0;
  CLOCK_SCAN_REFS.length = 0;
  return found;
};

const isSameCanonicalSlot = (left: CanonicalPage, right: CanonicalPage, slot: number) => {
  if (left.records[slot] !== undefined && left.records[slot] === right.records[slot]) return true;
  if (
    left.sources[slot] !== right.sources[slot] ||
    left.locations[slot] !== right.locations[slot] ||
    left.hashes[slot] !== right.hashes[slot] ||
    left.fingerprints[slot] !== right.fingerprints[slot]
  ) {
    return false;
  }
  const leftStart = left.edges[EDGE_STARTS + slot];
  const leftEnd = left.edges[EDGE_STARTS + slot + 1];
  const rightStart = right.edges[EDGE_STARTS + slot];
  if (leftEnd - leftStart !== right.edges[EDGE_STARTS + slot + 1] - rightStart) return false;
  for (let offset = 0; offset < leftEnd - leftStart; offset++) {
    if (left.edges[leftStart + offset] !== right.edges[rightStart + offset]) return false;
  }
  return true;
};

const clockObjectRefs = (
  object: Value,
  realm: Realm,
  refs: number[],
  path: Path,
  isInitial: boolean,
): boolean => {
  let protoVal: Value;
  let propsVal: Value;
  let privs: Value;
  let objectClass: string;
  let slots: Value;
  if (typeof object === "object" && object.kind === "Function") {
    const objShape = object.shape > 0 ? object.shape : getShape(object);
    if (objShape > 0) {
      const objRange = object.range;
      const protoIdx = PROTO_SLOTS[objShape];
      const propsIdx = PROPS_SLOTS[objShape];
      const privsIdx = PRIVS_SLOTS[objShape];
      const classIdx = CLASS_SLOTS[objShape];
      const slotsIdx = SLOTS_SLOTS[objShape];
      protoVal = protoIdx !== -1 ? objRange[protoIdx] : get(object, FIELDS.proto);
      propsVal = propsIdx !== -1 ? objRange[propsIdx] : get(object, FIELDS.props);
      privs = privsIdx !== -1 ? objRange[privsIdx] : get(object, FIELDS.privs);
      const classVal = classIdx !== -1 ? objRange[classIdx] : get(object, FIELDS.class);
      if (typeof classVal !== "string") throw new TlaEvaluationError("class isn't a string");
      objectClass = classVal;
      slots = slotsIdx !== -1 ? objRange[slotsIdx] : get(object, FIELDS.slots);
    } else {
      protoVal = get(object, FIELDS.proto);
      propsVal = get(object, FIELDS.props);
      privs = get(object, FIELDS.privs);
      objectClass = getString(object, FIELDS.class);
      slots = get(object, FIELDS.slots);
    }
  } else {
    protoVal = get(object, FIELDS.proto);
    propsVal = get(object, FIELDS.props);
    privs = get(object, FIELDS.privs);
    objectClass = getString(object, FIELDS.class);
    slots = get(object, FIELDS.slots);
  }
  if (typeof protoVal === "object" && protoVal.kind === "Function" && protoVal.domain.length >= 3) {
    clockRef(protoVal, refs);
  }
  const props = toFiniteFunction(propsVal);
  const propsRange = props.range;
  for (let bucketIndex = 0; bucketIndex < propsRange.length; bucketIndex++) {
    const bucket = toFiniteFunction(propsRange[bucketIndex]);
    const bucketRange = bucket.range;
    for (let propIndex = 0; propIndex < bucketRange.length; propIndex++) {
      const descriptor = bucketRange[propIndex];
      if (typeof descriptor === "object" && descriptor.kind === "Function") {
        const descShape = descriptor.shape > 0 ? descriptor.shape : getShape(descriptor);
        if (descShape > 0) {
          const descRange = descriptor.range;
          const valueIndex = VALUE_SLOTS[descShape];
          if (valueIndex !== -1) {
            const v = descRange[valueIndex];
            if (
              typeof v === "object" &&
              v.kind === "Function" &&
              v.domain.length >= 3 &&
              (v.shape === 0 || HOST_SLOTS[v.shape] !== -1)
            ) {
              clockRef(v, refs);
            }
          }
          const getterIndex = GET_SLOTS[descShape];
          if (getterIndex !== -1) {
            const v = descRange[getterIndex];
            if (
              typeof v === "object" &&
              v.kind === "Function" &&
              v.domain.length >= 3 &&
              (v.shape === 0 || HOST_SLOTS[v.shape] !== -1)
            ) {
              clockRef(v, refs);
            }
          }
          const setIndex = SET_SLOTS[descShape];
          if (setIndex !== -1) {
            const v = descRange[setIndex];
            if (
              typeof v === "object" &&
              v.kind === "Function" &&
              v.domain.length >= 3 &&
              (v.shape === 0 || HOST_SLOTS[v.shape] !== -1)
            ) {
              clockRef(v, refs);
            }
          }
        } else {
          const valueIndex = findFieldIndex(descriptor.domain, "value");
          if (valueIndex !== -1) clockRef(descriptor.range[valueIndex], refs);
          const getterIndex = findFieldIndex(descriptor.domain, "get");
          if (getterIndex !== -1) clockRef(descriptor.range[getterIndex], refs);
          const setIndex = findFieldIndex(descriptor.domain, "set");
          if (setIndex !== -1) clockRef(descriptor.range[setIndex], refs);
        }
      } else {
        descriptorRefs(descriptor, realm, refs, path);
      }
    }
  }
  if (getList(privs).length > 0) elementListRefs(privs, realm, refs, path);
  if (PLAIN_CLASSES.has(objectClass)) {
    if (hasField(slots, FIELDS.initializers)) {
      const initializers = getList(get(slots, FIELDS.initializers));
      for (let index = 0; index < initializers.length; index++) clockRef(initializers[index], refs);
    }
    if (CLOCK_DATA_CLASSES.has(objectClass)) clockRef(get(slots, FIELDS.data), refs);
    return true;
  }
  if (objectClass === "function") {
    clockRef(get(slots, FIELDS.home), refs);
    const fields = get(slots, FIELDS.fields);
    if (getList(fields).length > 0) elementListRefs(fields, realm, refs, path);
    const privateMethods = get(slots, FIELDS.privateMethods);
    if (getList(privateMethods).length > 0) elementListRefs(privateMethods, realm, refs, path);
    const initializers = get(slots, FIELDS.initializers);
    if (!isModelValue(initializers, "Empty")) {
      const list = getList(initializers);
      for (let index = 0; index < list.length; index++) clockRef(list[index], refs);
    }
    return true;
  }
  if (objectClass === "weakMap") {
    const data = toFiniteFunction(get(slots, FIELDS.weakMapData));
    const range = data.range;
    for (let index = 0; index < range.length; index++) clockRef(range[index], refs);
    return true;
  }
  if (objectClass === "proxy") {
    clockRef(get(slots, FIELDS.target), refs);
    clockRef(get(slots, FIELDS.handler), refs);
    return true;
  }
  if (isInitial) return false;
  slotRefs(object, realm, refs, path);
  return true;
};

const clockEnvironmentRefs = (environment: Value, refs: number[]) => {
  let kind: string;
  let bVal: Value | undefined;
  if (typeof environment === "object" && environment.kind === "Function") {
    const envShape = environment.shape > 0 ? environment.shape : getShape(environment);
    if (envShape > 0) {
      const envRange = environment.range;
      const kindIdx = KIND_SLOTS[envShape];
      const kindVal = kindIdx !== -1 ? envRange[kindIdx] : get(environment, FIELDS.kind);
      if (typeof kindVal !== "string") throw new TlaEvaluationError("kind isn't a string");
      kind = kindVal;
      const bIdx = B_SLOTS[envShape];
      if (bIdx !== -1) bVal = envRange[bIdx];
    } else {
      kind = getString(environment, FIELDS.kind);
    }
  } else {
    kind = getString(environment, FIELDS.kind);
  }
  if (kind === "declarative" || kind === "catch" || kind === "module" || kind === "function") {
    const bindings = toFiniteFunction(bVal ?? get(environment, FIELDS.b));
    const range = bindings.range;
    for (let index = 0; index < range.length; index++) {
      const binding = range[index];
      if (typeof binding === "object" && binding.kind === "Function") {
        const bindShape = binding.shape > 0 ? binding.shape : getShape(binding);
        const valueIndex =
          bindShape > 0 ? VALUE_SLOTS[bindShape] : findFieldIndex(binding.domain, "value");
        if (valueIndex !== -1) {
          const v = binding.range[valueIndex];
          if (
            typeof v === "object" &&
            v.kind === "Function" &&
            v.domain.length >= 3 &&
            (v.shape === 0 || HOST_SLOTS[v.shape] !== -1)
          ) {
            clockRef(v, refs);
          }
        }
      } else {
        clockRef(get(binding, FIELDS.value), refs);
      }
    }
    if (kind === "function") {
      clockRef(get(environment, FIELDS.this), refs);
      clockRef(get(environment, FIELDS.fn), refs);
      clockRef(get(environment, FIELDS.newTarget), refs);
    }
  } else if (kind === "object") {
    clockRef(get(environment, FIELDS.obj), refs);
  } else if (kind === "global") {
    clockRef(get(environment, FIELDS.this), refs);
  } else {
    throw createUnkeptError(`an environment of kind ${kind}`);
  }
};

const getClockHolders = (state: Value, initial: Value, context: Context | undefined) => {
  const timeNodes = getList(get(get(state, FIELDS.time), FIELDS.nodes));
  if (timeNodes.length === 0) {
    return createRecord([
      ["envs", createSortedSet([])],
      ["modules", createSortedSet([])],
      ["nodes", createSortedSet([])],
      ["objects", createSortedSet([])],
    ]);
  }
  const objs = get(state, FIELDS.objs);
  const envs = get(state, FIELDS.envs);
  const realm: Realm = {
    objects: getNumber(objs, FIELDS.size),
    environments: getNumber(envs, FIELDS.size),
    context,
    isClockScan: true,
    foundClock: false,
  };
  const path: Path = { steps: [], located: undefined };
  const refs: number[] = [];
  const isNodeHeld = new Uint8Array(timeNodes.length + 1);
  const isHolding = () => {
    for (let index = 0; index < refs.length; index++) isNodeHeld[refs[index]] = 1;
    const isHeld = refs.length > 0;
    refs.length = 0;
    return isHeld;
  };
  const initialObjs = get(initial, FIELDS.objs);
  const initialSize = getNumber(initialObjs, FIELDS.size);
  const pages = getList(get(objs, FIELDS.pages));
  const initialPages = getList(get(initialObjs, FIELDS.pages));
  const getInitialObject = createHeapReader(initialObjs);
  const objects: number[] = [];
  const objectPageCount = Math.ceil(realm.objects / PAGE_SIZE);
  for (let pageIndex = 0; pageIndex < objectPageCount; pageIndex++) {
    const page = pages[pageIndex];
    const startId = pageIndex * PAGE_SIZE + 1;
    const endId = Math.min(realm.objects, startId + PAGE_SIZE - 1);
    const initialPage = initialPages[pageIndex];
    if (endId <= initialSize && page === initialPage) continue;
    if (isCanonicalPage(page)) {
      const writtenSlots = page.writtenSlots;
      if (writtenSlots === undefined && !page.hasClock) continue;
      const initialCanon =
        initialPage !== undefined && isCanonicalPage(initialPage) ? initialPage : undefined;
      const slotCount = endId - startId + 1;
      const wordCount = (slotCount + 31) >> 5;
      for (let word = 0; word < wordCount; word++) {
        let mask = page.edges[CLOCK_BITS + word] | (writtenSlots?.[word] ?? 0);
        while (mask !== 0) {
          const lowBit = mask & -mask;
          const slot = (word << 5) + (31 - Math.clz32(lowBit));
          mask ^= lowBit;
          if (slot >= slotCount) break;
          const id = startId + slot;
          const isInitial = id <= initialSize;
          if (isInitial) {
            if (page === initialPage) continue;
            if (initialCanon !== undefined && isSameCanonicalSlot(page, initialCanon, slot))
              continue;
          }
          const candidate = page.records[slot] ?? page.sources[slot];
          const isHandled = clockObjectRefs(candidate, realm, refs, path, isInitial);
          if (!isHandled) {
            const actual = getPageRecord(page, slot);
            if (valuesEqual(actual, getInitialObject(id))) {
              refs.length = 0;
              continue;
            }
            slotRefs(actual, realm, refs, path);
          }
          if (refs.length === 0) continue;
          if (
            isInitial &&
            isHandled &&
            valuesEqual(getPageRecord(page, slot), getInitialObject(id))
          ) {
            refs.length = 0;
            continue;
          }
          isHolding();
          objects.push(id);
        }
      }
    } else {
      const pageList = getList(page);
      const initialPageList =
        initialPage !== undefined && !isCanonicalPage(initialPage)
          ? getList(initialPage)
          : undefined;
      for (let id = startId; id <= endId; id++) {
        const slot = id - startId;
        const isInitial = id <= initialSize;
        if (isInitial && page === initialPage) continue;
        const candidate = pageList[slot];
        if (isInitial && initialPageList !== undefined && candidate === initialPageList[slot]) {
          continue;
        }
        const isHandled = clockObjectRefs(candidate, realm, refs, path, isInitial);
        if (!isHandled) {
          if (valuesEqual(candidate, getInitialObject(id))) {
            refs.length = 0;
            continue;
          }
          slotRefs(candidate, realm, refs, path);
        }
        if (refs.length === 0) continue;
        if (isInitial && isHandled && valuesEqual(candidate, getInitialObject(id))) {
          refs.length = 0;
          continue;
        }
        isHolding();
        objects.push(id);
      }
    }
  }
  const initialTimeNodes = getList(get(get(initial, FIELDS.time), FIELDS.nodes));
  const shouldSkipInitialEnvs = initialTimeNodes.length === 0;
  const initialEnvs = get(initial, FIELDS.envs);
  const initialEnvSize = getNumber(initialEnvs, FIELDS.size);
  const envPages = getList(get(envs, FIELDS.pages));
  const initialEnvPages = getList(get(initialEnvs, FIELDS.pages));
  const environments: number[] = [];
  const envPageCount = Math.ceil(realm.environments / PAGE_SIZE);
  for (let pageIndex = 0; pageIndex < envPageCount; pageIndex++) {
    const page = envPages[pageIndex];
    const startId = pageIndex * PAGE_SIZE + 1;
    const endId = Math.min(realm.environments, startId + PAGE_SIZE - 1);
    const initialPage = initialEnvPages[pageIndex];
    if (shouldSkipInitialEnvs && endId <= initialEnvSize && page === initialPage) continue;
    if (isCanonicalPage(page)) {
      const writtenSlots = page.writtenSlots;
      if (writtenSlots === undefined && !page.hasClock) continue;
      const initialCanon =
        shouldSkipInitialEnvs && initialPage !== undefined && isCanonicalPage(initialPage)
          ? initialPage
          : undefined;
      const slotCount = endId - startId + 1;
      const wordCount = (slotCount + 31) >> 5;
      for (let word = 0; word < wordCount; word++) {
        let mask = page.edges[CLOCK_BITS + word] | (writtenSlots?.[word] ?? 0);
        while (mask !== 0) {
          const lowBit = mask & -mask;
          const slot = (word << 5) + (31 - Math.clz32(lowBit));
          mask ^= lowBit;
          if (slot >= slotCount) break;
          const id = startId + slot;
          if (shouldSkipInitialEnvs && id <= initialEnvSize) {
            if (page === initialPage) continue;
            if (initialCanon !== undefined && isSameCanonicalSlot(page, initialCanon, slot))
              continue;
          }
          clockEnvironmentRefs(page.records[slot] ?? page.sources[slot], refs);
          if (isHolding()) environments.push(id);
        }
      }
    } else {
      const pageList = getList(page);
      const initialPageList =
        shouldSkipInitialEnvs && initialPage !== undefined && !isCanonicalPage(initialPage)
          ? getList(initialPage)
          : undefined;
      for (let id = startId; id <= endId; id++) {
        const slot = id - startId;
        if (shouldSkipInitialEnvs && id <= initialEnvSize && page === initialPage) continue;
        const candidate = pageList[slot];
        if (
          shouldSkipInitialEnvs &&
          id <= initialEnvSize &&
          initialPageList !== undefined &&
          candidate === initialPageList[slot]
        ) {
          continue;
        }
        clockEnvironmentRefs(candidate, refs);
        if (isHolding()) environments.push(id);
      }
    }
  }
  const modules = getList(get(state, FIELDS.modules));
  const moduleHolders: number[] = [];
  for (let index = 0; index < modules.length; index++) {
    moduleRefs(modules[index], realm, refs, path);
    if (isHolding()) moduleHolders.push(index + 1);
  }
  const nodes: number[] = [];
  for (let node = 1; node < isNodeHeld.length; node++) if (isNodeHeld[node] === 1) nodes.push(node);
  return createRecord([
    ["envs", createSortedSet(environments)],
    ["modules", createSortedSet(moduleHolders)],
    ["nodes", createSortedSet(nodes)],
    ["objects", createSortedSet(objects)],
  ]);
};

interface ParsedSymModelSets {
  groups: ModelValue[][];
  byName: Map<string, number>;
}

const symModelSetsCache = new WeakMap<FunctionValue, ParsedSymModelSets>();

const getParsedSymModelSets = (setsValue: Value): ParsedSymModelSets => {
  const fn = toFiniteFunction(setsValue);
  const cached = symModelSetsCache.get(fn);
  if (cached !== undefined) return cached;
  const groups: ModelValue[][] = [];
  const byName = new Map<string, number>();
  const outer = getList(fn);
  for (let g = 0; g < outer.length; g++) {
    const inner = getList(outer[g]);
    const members: ModelValue[] = [];
    for (let i = 0; i < inner.length; i++) {
      const member = inner[i];
      if (!isTlaModelValue(member)) continue;
      members.push(member);
      byName.set(member.name, g);
    }
    members.sort(compareValues);
    groups.push(members);
  }
  const parsed = { groups, byName };
  symModelSetsCache.set(fn, parsed);
  return parsed;
};

const collectPresentModelValues = (
  value: Value,
  byName: Map<string, number>,
  seenNames: Set<string>,
  presentByGroup: ModelValue[][],
): void => {
  if (typeof value !== "object") return;
  if (isTlaModelValue(value)) {
    const group = byName.get(value.name);
    if (group !== undefined && !seenNames.has(value.name)) {
      seenNames.add(value.name);
      presentByGroup[group].push(value);
    }
    return;
  }
  if (isFunctionValue(value)) {
    const fn = toFiniteFunction(value);
    for (let i = 0; i < fn.domain.length; i++) {
      collectPresentModelValues(fn.domain[i], byName, seenNames, presentByGroup);
    }
    for (let i = 0; i < fn.range.length; i++) {
      collectPresentModelValues(fn.range[i], byName, seenNames, presentByGroup);
    }
    return;
  }
  if (isSetValue(value)) {
    const set = toFiniteSet(value);
    for (let i = 0; i < set.elements.length; i++) {
      collectPresentModelValues(set.elements[i], byName, seenNames, presentByGroup);
    }
  }
};

const MAX_EXACT_SYMMETRY_PERMS = 5040;

const countFactorialProduct = (sizes: readonly number[]): number => {
  let total = 1;
  for (let g = 0; g < sizes.length; g++) {
    for (let k = 2; k <= sizes[g]; k++) {
      total *= k;
      if (total > MAX_EXACT_SYMMETRY_PERMS) return total;
    }
  }
  return total;
};

const forEachGroupBijection = <T>(
  presentByGroup: readonly (readonly T[])[],
  targetsByGroup: readonly (readonly T[])[],
  groupIndex: number,
  assign: (src: T, dst: T) => void,
  unassign: (src: T) => void,
  onComplete: () => void,
): void => {
  if (groupIndex >= presentByGroup.length) {
    onComplete();
    return;
  }
  const present = presentByGroup[groupIndex];
  const k = present.length;
  if (k === 0) {
    forEachGroupBijection(
      presentByGroup,
      targetsByGroup,
      groupIndex + 1,
      assign,
      unassign,
      onComplete,
    );
    return;
  }
  const targets = targetsByGroup[groupIndex];
  const used = new Uint8Array(k);
  const pick = (pos: number): void => {
    if (pos === k) {
      forEachGroupBijection(
        presentByGroup,
        targetsByGroup,
        groupIndex + 1,
        assign,
        unassign,
        onComplete,
      );
      return;
    }
    const src = present[pos];
    for (let t = 0; t < k; t++) {
      if (used[t] !== 0) continue;
      used[t] = 1;
      assign(src, targets[t]);
      pick(pos + 1);
      unassign(src);
      used[t] = 0;
    }
  };
  pick(0);
};

const canonicalSymmetry = (value: Value, setsValue: Value): Value => {
  const { groups, byName } = getParsedSymModelSets(setsValue);
  if (groups.length === 0) return value;
  const presentByGroup: ModelValue[][] = groups.map(() => []);
  const seenNames = new Set<string>();
  collectPresentModelValues(value, byName, seenNames, presentByGroup);
  if (seenNames.size === 0) return value;

  const sizes = presentByGroup.map((list) => list.length);
  const totalPerms = countFactorialProduct(sizes);
  if (totalPerms > MAX_EXACT_SYMMETRY_PERMS) {
    const images: Images = new Map();
    for (let g = 0; g < groups.length; g++) {
      const present = presentByGroup[g];
      const targets = groups[g];
      for (let i = 0; i < present.length; i++) {
        if (present[i].name !== targets[i].name) images.set(present[i].name, targets[i]);
      }
    }
    return images.size === 0 ? value : permuteValue(value, images);
  }

  const images: Images = new Map();
  let best: Value | undefined;
  forEachGroupBijection(
    presentByGroup,
    groups,
    0,
    (src, dst) => {
      if (src.name !== dst.name) images.set(src.name, dst);
      else images.delete(src.name);
    },
    (src) => {
      images.delete(src.name);
    },
    () => {
      const candidate = images.size === 0 ? value : permuteValue(value, images);
      if (best === undefined || compareValues(candidate, best) < 0) best = candidate;
    },
  );
  return best ?? value;
};

interface ParsedSymStringSets {
  groups: { text: string; value: FunctionValue }[][];
  byText: Map<string, { group: number; index: number; value: FunctionValue }>;
  minLen: number;
  maxLen: number;
}

const symStringSetsCache = new WeakMap<FunctionValue, ParsedSymStringSets>();

const decodeJsStringRecord = (value: Value, minLen: number, maxLen: number): string | undefined => {
  if (!isRecordValue(value) || value.domain.length !== 2) return undefined;
  const typeIndex = getFieldIndex(value, FIELDS.type);
  if (typeIndex === -1 || value.range[typeIndex] !== "string") return undefined;
  const valueIndex = getFieldIndex(value, FIELDS.value);
  if (valueIndex === -1) return undefined;
  const unitsVal = value.range[valueIndex];
  if (!isFunctionValue(unitsVal)) return undefined;
  const units = toFiniteFunction(unitsVal).range;
  const len = units.length;
  if (len < minLen || len > maxLen) return undefined;
  let text = "";
  for (let i = 0; i < len; i++) {
    const code = units[i];
    if (typeof code !== "number") return undefined;
    text += String.fromCharCode(code);
  }
  return text;
};

const getParsedSymStringSets = (setsValue: Value): ParsedSymStringSets => {
  const fn = toFiniteFunction(setsValue);
  const cached = symStringSetsCache.get(fn);
  if (cached !== undefined) return cached;
  const groups: { text: string; value: FunctionValue }[][] = [];
  const byText = new Map<string, { group: number; index: number; value: FunctionValue }>();
  let minLen = Infinity;
  let maxLen = 0;
  const outer = getList(fn);
  for (let g = 0; g < outer.length; g++) {
    const inner = getList(outer[g]);
    const members: { text: string; value: FunctionValue }[] = [];
    for (let i = 0; i < inner.length; i++) {
      const entry = inner[i];
      const text = decodeJsStringRecord(entry, 0, Infinity);
      if (text === undefined || !isRecordValue(entry)) continue;
      if (text.length < minLen) minLen = text.length;
      if (text.length > maxLen) maxLen = text.length;
      members.push({ text, value: entry });
    }
    members.sort((a, b) => compareValues(a.value, b.value));
    for (let i = 0; i < members.length; i++) {
      byText.set(members[i].text, { group: g, index: i, value: members[i].value });
    }
    groups.push(members);
  }
  const parsed = { groups, byText, minLen, maxLen };
  symStringSetsCache.set(fn, parsed);
  return parsed;
};

const collectSymStringsInValue = (
  value: Value,
  parsed: ParsedSymStringSets,
  seenTexts: Set<string>,
  presentByGroup: { text: string; value: FunctionValue }[][],
): boolean => {
  if (typeof value !== "object") return false;
  if (isRecordValue(value) && value.domain.length === 2) {
    const text = decodeJsStringRecord(value, parsed.minLen, parsed.maxLen);
    if (text !== undefined) {
      const hit = parsed.byText.get(text);
      if (hit !== undefined) {
        if (!seenTexts.has(text)) {
          seenTexts.add(text);
          presentByGroup[hit.group].push({ text, value: hit.value });
        }
        return true;
      }
      return false;
    }
  }
  let found = false;
  if (isFunctionValue(value)) {
    const fn = toFiniteFunction(value);
    for (let i = 0; i < fn.domain.length; i++) {
      if (collectSymStringsInValue(fn.domain[i], parsed, seenTexts, presentByGroup)) found = true;
    }
    for (let i = 0; i < fn.range.length; i++) {
      if (collectSymStringsInValue(fn.range[i], parsed, seenTexts, presentByGroup)) found = true;
    }
    return found;
  }
  if (isSetValue(value)) {
    const set = toFiniteSet(value);
    for (let i = 0; i < set.elements.length; i++) {
      if (collectSymStringsInValue(set.elements[i], parsed, seenTexts, presentByGroup)) {
        found = true;
      }
    }
  }
  return found;
};

const permuteSymStringsInValue = (
  value: Value,
  parsed: ParsedSymStringSets,
  mapping: Map<string, FunctionValue>,
): Value => {
  if (typeof value !== "object") return value;
  if (isRecordValue(value) && value.domain.length === 2) {
    const text = decodeJsStringRecord(value, parsed.minLen, parsed.maxLen);
    if (text !== undefined) {
      return mapping.get(text) ?? value;
    }
  }
  if (isFunctionValue(value)) {
    const fn = toFiniteFunction(value);
    let domainChanged = false;
    let newDomain: Value[] | undefined;
    for (let i = 0; i < fn.domain.length; i++) {
      const key = fn.domain[i];
      const nextKey = permuteSymStringsInValue(key, parsed, mapping);
      if (nextKey !== key) {
        if (newDomain === undefined) newDomain = fn.domain.slice();
        newDomain[i] = nextKey;
        domainChanged = true;
      }
    }
    let rangeChanged = false;
    let newRange: Value[] | undefined;
    for (let i = 0; i < fn.range.length; i++) {
      const val = fn.range[i];
      const nextVal = permuteSymStringsInValue(val, parsed, mapping);
      if (nextVal !== val) {
        if (newRange === undefined) newRange = fn.range.slice();
        newRange[i] = nextVal;
        rangeChanged = true;
      }
    }
    if (!domainChanged && !rangeChanged) return value;
    if (domainChanged && newDomain !== undefined) {
      const finalRange = newRange ?? fn.range;
      const pairs: [Value, Value][] = [];
      for (let i = 0; i < newDomain.length; i++) pairs.push([newDomain[i], finalRange[i]]);
      return createFunction(pairs);
    }
    return createChangedFunction(fn, newRange ?? fn.range);
  }
  if (isSetValue(value)) {
    const set = toFiniteSet(value);
    let changed = false;
    let elements: Value[] | undefined;
    for (let i = 0; i < set.elements.length; i++) {
      const el = set.elements[i];
      const nextEl = permuteSymStringsInValue(el, parsed, mapping);
      if (nextEl !== el) {
        if (elements === undefined) elements = set.elements.slice();
        elements[i] = nextEl;
        changed = true;
      }
    }
    return changed && elements !== undefined ? createSet(elements) : value;
  }
  return value;
};

const getHeapEntryFromPages = (pages: Value[], id: number): Value => {
  const zero = id - 1;
  const page = pages[zero >> PAGE_BITS];
  const slot = zero & (PAGE_SIZE - 1);
  return isCanonicalPage(page) ? getPageRecord(page, slot) : getList(page)[slot];
};

const setHeapEntries = (heap: Value, updates: { id: number; value: Value }[]): Value => {
  if (updates.length === 0) return heap;
  const size = get(heap, FIELDS.size) as number;
  const pages = getList(get(heap, FIELDS.pages));
  const nextPages = pages.slice();
  const modifiedPages = new Map<number, Value[]>();
  for (let i = 0; i < updates.length; i++) {
    const { id, value } = updates[i];
    const zero = id - 1;
    const pageIndex = zero >> PAGE_BITS;
    const slot = zero & (PAGE_SIZE - 1);
    let pageRange = modifiedPages.get(pageIndex);
    if (pageRange === undefined) {
      const existingPage = nextPages[pageIndex];
      if (isCanonicalPage(existingPage)) {
        const len = existingPage.domain.length;
        pageRange = [];
        for (let s = 0; s < len; s++) pageRange.push(getPageRecord(existingPage, s));
      } else {
        pageRange = getList(existingPage).slice();
      }
      modifiedPages.set(pageIndex, pageRange);
    }
    pageRange[slot] = value;
  }
  for (const [pageIndex, pageRange] of modifiedPages) {
    nextPages[pageIndex] = createTuple(pageRange);
  }
  return createHeap(heap, size, nextPages);
};

const canonicalSymHeap = (state: Value, initial: Value, setsValue: Value): Value => {
  const parsed = getParsedSymStringSets(setsValue);
  if (parsed.groups.length === 0) return state;

  const stateEnvsVal = get(state, FIELDS.envs);
  const initEnvsVal = get(initial, FIELDS.envs);
  const stateObjsVal = get(state, FIELDS.objs);
  const initObjsVal = get(initial, FIELDS.objs);
  const stateEnvsSize = get(stateEnvsVal, FIELDS.size) as number;
  const initEnvsSize = get(initEnvsVal, FIELDS.size) as number;
  const stateObjsSize = get(stateObjsVal, FIELDS.size) as number;
  const initObjsSize = get(initObjsVal, FIELDS.size) as number;
  const stateEnvPages = getList(get(stateEnvsVal, FIELDS.pages));
  const initEnvPages = getList(get(initEnvsVal, FIELDS.pages));
  const stateObjPages = getList(get(stateObjsVal, FIELDS.pages));
  const initObjPages = getList(get(initObjsVal, FIELDS.pages));

  const presentByGroup: { text: string; value: FunctionValue }[][] = parsed.groups.map(() => []);
  const seenTexts = new Set<string>();
  const affectedEnvs: { id: number; value: Value }[] = [];
  const affectedObjs: { id: number; value: Value }[] = [];

  for (let p = 0; p < stateEnvPages.length; p++) {
    const startId = p * PAGE_SIZE + 1;
    const endId = Math.min(stateEnvsSize, startId + PAGE_SIZE - 1);
    if (p < initEnvPages.length && endId <= initEnvsSize && stateEnvPages[p] === initEnvPages[p]) {
      continue;
    }
    for (let id = startId; id <= endId; id++) {
      const entry = getHeapEntryFromPages(stateEnvPages, id);
      if (id <= initEnvsSize && entry === getHeapEntryFromPages(initEnvPages, id)) continue;
      if (collectSymStringsInValue(entry, parsed, seenTexts, presentByGroup)) {
        affectedEnvs.push({ id, value: entry });
      }
    }
  }
  for (let p = 0; p < stateObjPages.length; p++) {
    const startId = p * PAGE_SIZE + 1;
    const endId = Math.min(stateObjsSize, startId + PAGE_SIZE - 1);
    if (p < initObjPages.length && endId <= initObjsSize && stateObjPages[p] === initObjPages[p]) {
      continue;
    }
    for (let id = startId; id <= endId; id++) {
      const entry = getHeapEntryFromPages(stateObjPages, id);
      if (id <= initObjsSize && entry === getHeapEntryFromPages(initObjPages, id)) continue;
      if (collectSymStringsInValue(entry, parsed, seenTexts, presentByGroup)) {
        affectedObjs.push({ id, value: entry });
      }
    }
  }
  if (seenTexts.size === 0) return state;

  const sizes = presentByGroup.map((list) => list.length);
  const totalPerms = countFactorialProduct(sizes);
  let bestMapping: Map<string, FunctionValue> | undefined;

  if (totalPerms > MAX_EXACT_SYMMETRY_PERMS) {
    bestMapping = new Map();
    for (let g = 0; g < parsed.groups.length; g++) {
      const present = presentByGroup[g];
      const targets = parsed.groups[g];
      for (let i = 0; i < present.length; i++) {
        if (present[i].text !== targets[i].text) bestMapping.set(present[i].text, targets[i].value);
      }
    }
  } else {
    const mapping = new Map<string, FunctionValue>();
    let bestAffected: Value[] | undefined;
    forEachGroupBijection(
      presentByGroup,
      parsed.groups,
      0,
      (src, dst) => {
        if (src.text !== dst.text) mapping.set(src.text, dst.value);
        else mapping.delete(src.text);
      },
      (src) => {
        mapping.delete(src.text);
      },
      () => {
        const candidate: Value[] = [];
        let cursor = 0;
        let cmp = 0;
        for (let i = 0; i < affectedEnvs.length; i++) {
          const val =
            mapping.size === 0
              ? affectedEnvs[i].value
              : permuteSymStringsInValue(affectedEnvs[i].value, parsed, mapping);
          candidate.push(val);
          if (bestAffected !== undefined && cmp === 0) {
            cmp = compareValues(val, bestAffected[cursor]);
            if (cmp > 0) return;
          }
          cursor++;
        }
        for (let i = 0; i < affectedObjs.length; i++) {
          const val =
            mapping.size === 0
              ? affectedObjs[i].value
              : permuteSymStringsInValue(affectedObjs[i].value, parsed, mapping);
          candidate.push(val);
          if (bestAffected !== undefined && cmp === 0) {
            cmp = compareValues(val, bestAffected[cursor]);
            if (cmp > 0) return;
          }
          cursor++;
        }
        if (bestAffected === undefined || cmp < 0) {
          bestAffected = candidate;
          bestMapping = new Map(mapping);
        }
      },
    );
  }

  if (bestMapping === undefined || bestMapping.size === 0) return state;
  const winningMapping = bestMapping;

  const envUpdates = affectedEnvs.map(({ id, value }) => ({
    id,
    value: permuteSymStringsInValue(value, parsed, winningMapping),
  }));
  const objUpdates = affectedObjs.map(({ id, value }) => ({
    id,
    value: permuteSymStringsInValue(value, parsed, winningMapping),
  }));

  return exceptByFields(state, [
    [FIELDS.envs, (inner) => setHeapEntries(inner, envUpdates)],
    [FIELDS.objs, (inner) => setHeapEntries(inner, objUpdates)],
  ]);
};

interface RefinementEdgeEntry {
  from: Value;
  targets: Value;
}

const refinementEdgeIndexCache = new WeakMap<FunctionValue, Map<number, RefinementEdgeEntry[]>>();

const getRefinementEdgeIndex = (edgePairsValue: Value): Map<number, RefinementEdgeEntry[]> => {
  const fn = toFiniteFunction(edgePairsValue);
  const cached = refinementEdgeIndexCache.get(fn);
  if (cached !== undefined) return cached;
  const index = new Map<number, RefinementEdgeEntry[]>();
  const pairs = getList(fn);
  for (let i = 0; i < pairs.length; i++) {
    const pair = getList(pairs[i]);
    if (pair.length < 2) continue;
    const from = pair[0];
    const targets = pair[1];
    const hash = getValueHash(from);
    let bucket = index.get(hash);
    if (bucket === undefined) {
      bucket = [];
      index.set(hash, bucket);
    }
    bucket.push({ from, targets });
  }
  refinementEdgeIndexCache.set(fn, index);
  return index;
};

const refinementStepHolds = (edgePairsValue: Value, from: Value, to: Value): boolean => {
  const index = getRefinementEdgeIndex(edgePairsValue);
  const bucket = index.get(getValueHash(from));
  if (bucket === undefined) return false;
  for (let i = 0; i < bucket.length; i++) {
    if (valuesEqual(bucket[i].from, from)) {
      return isElementOf(to, bucket[i].targets);
    }
  }
  return false;
};

const refinementValueCache = new WeakMap<object, Map<string, Value>>();

const evalRefinementValue = (tag: Value, state: Value, compute: () => Value): Value => {
  if (typeof tag === "string" && isFunctionValue(state)) {
    const stateMap = refinementValueCache.get(state);
    const cached = stateMap?.get(tag);
    if (cached !== undefined) return cached;
    const computed = compute();
    let nextMap = stateMap;
    if (nextMap === undefined) {
      nextMap = new Map();
      refinementValueCache.set(state, nextMap);
    }
    nextMap.set(tag, computed);
    return computed;
  }
  return compute();
};

export const JS_TLA_CANONICAL_OPERATORS = [
  defineContextOperator("ClockHolders", 2, (args, context) =>
    getClockHolders(getValue(args, 0, "ClockHolders"), getValue(args, 1, "ClockHolders"), context),
  ),
  defineContextOperator("CanonicalSymmetry", 2, (args) =>
    canonicalSymmetry(
      getValue(args, 0, "CanonicalSymmetry"),
      getValue(args, 1, "CanonicalSymmetry"),
    ),
  ),
  defineContextOperator("CanonicalSymHeap", 3, (args) =>
    canonicalSymHeap(
      getValue(args, 0, "CanonicalSymHeap"),
      getValue(args, 1, "CanonicalSymHeap"),
      getValue(args, 2, "CanonicalSymHeap"),
    ),
  ),
  defineContextOperator("RefinementStepHolds", 3, (args) =>
    refinementStepHolds(
      getValue(args, 0, "RefinementStepHolds"),
      getValue(args, 1, "RefinementStepHolds"),
      getValue(args, 2, "RefinementStepHolds"),
    ),
  ),
  {
    ...defineLazyOperator("RefinementValue", 3, (args) =>
      evalRefinementValue(
        getThunk(args, 0, "RefinementValue")(),
        getThunk(args, 1, "RefinementValue")(),
        () => getThunk(args, 2, "RefinementValue")(),
      ),
    ),
    evaluateLazy: (args: Expression[], context: Context) => {
      const tag = evaluate(args[0], context);
      const state = evaluate(args[1], context);
      const evalContext =
        context.next === NULL_STATE || context.isPrimed === true
          ? { ...context, next: undefined, isPrimed: undefined }
          : context;
      return evalRefinementValue(tag, state, () => evaluate(args[2], evalContext));
    },
  },
  defineContextOperator("CanonicalStateOf", 3, (args, context) => {
    const state = getValue(args, 0, "CanonicalStateOf");
    const initial = getValue(args, 1, "CanonicalStateOf");
    const files = getValue(args, 2, "CanonicalStateOf");
    const canonical = canonicalStateOf(state, initial, files, true, context);
    if (!canonicalCounts.isDifferential) return canonical;
    const total = canonicalCounts.reused + canonicalCounts.full;
    if (total % 100 === 0) {
      globalThis.process?.stderr?.write(
        `tla-ts step differential: ${canonicalCounts.reused} canonical forms reused the walk, ${canonicalCounts.full} walked in full${[...canonicalCounts.fallbacks].map((entry) => `; ${entry[1]} as ${entry[0]}`).join("")}\n`,
      );
    }
    if (!areSameForms(canonical, canonicalStateOf(state, initial, files, false, context))) {
      throw new TlaEvaluationError(
        "CanonicalStateOf's incremental form differs from its full form",
      );
    }
    return canonical;
  }),
];
