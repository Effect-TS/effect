import { TlaError } from "./errors";
import {
  attachWalkLogs,
  CanonicalOut,
  createCanonicalOut,
  getCanonicalOutNumbers,
  makeRecord,
} from "./js-tla-canonical";
import {
  applyFunction,
  CanonicalPage,
  createModelValue,
  createScalarTuple,
  createSortedFunction,
  createSortedRecord,
  createSortedSet,
  type FunctionValue,
  getDomain,
  getDomainInterval,
  getDomainOfInterval,
  getRecordShape,
  isLazyValueExpanded,
  type LazyFunctionValue,
  setFunctionClass,
  TextUnits,
  VALUE_SCALAR_RANGE,
  type Value,
  type ObjectValue,
} from "./values";

const FALSE_TAG = 0;
const TRUE_TAG = 1;
const INTEGER_TAG = 2;
const STRING_TAG = 3;
const MODEL_VALUE_TAG = 4;
const SET_TAG = 5;
const FUNCTION_TAG = 6;
const INTERVAL_FUNCTION_TAG = 7;
const LAZY_FUNCTION_TAG = 8;
const PAGE_TAG = 9;
const REFERENCE_TAG = 10;
const BASE_TAG = 11;
const INTERVAL_TAG = 12;
const UNDEFINED_TAG = 13;
const LIST_TAG = 14;
const CANONICAL_OUT_TAG = 15;
const TEXT_UNITS_TAG = 16;
const UNITS_TUPLE_TAG = 17;
const SHARED_RECORD_DEF_TAG = 18;
const SHARED_RECORD_REF_TAG = 19;

const FUNCTION_CLASSES: FunctionValue["functionClass"][] = [undefined, "tuple", "record"];

const SET_FIELD_COUNT = 6;
const FUNCTION_FIELD_COUNT = 9;

const PENDING = {};

export interface EncodedStates {
  words: Int32Array;
  strings: string[];
  count: number;
}

export interface Seeds {
  objects: readonly object[];
  numbers: ReadonlyMap<object, number>;
}

export interface ObjectBase {
  seeds: Seeds;
  objects: readonly object[];
  numbers: ReadonlyMap<object, number>;
}

export interface StateEncoder {
  encode: (state: Value[], base?: ObjectBase) => boolean;
  encodeEach: (values: readonly Value[]) => number[];
  getObjects: () => object[];
  getSeeds: () => Seeds;
  finish: () => EncodedStates;
}

const isPlain = (value: object) => Object.getPrototypeOf(value) === Object.prototype;

export interface StateEncoderOptions {
  readonly allowObservedEnumerated?: boolean;
}

export const createStateEncoder = (options?: StateEncoderOptions): StateEncoder => {
  const allowObservedEnumerated = options?.allowObservedEnumerated === true;
  let words = new Int32Array(1024);
  let length = 0;
  let count = 0;
  const strings: string[] = [];
  const stringIndexes = new Map<string, number>();
  let objects = new Map<object, number>();
  let objectList: object[] = [];
  let recordShapeIds = new Map<number, number>();
  let recordDomainKeyIds = new Map<string, number>();
  let recordDomainEntries: (readonly [shape: number, key: string | undefined])[] = [];
  let base: ObjectBase | undefined;
  const pushWord = (word: number) => {
    if (length === words.length) {
      const grown = new Int32Array(words.length * 2);
      grown.set(words);
      words = grown;
    }
    words[length++] = word;
  };
  const pushString = (value: string) => {
    const known = stringIndexes.get(value);
    if (known !== undefined) return pushWord(known);
    stringIndexes.set(value, strings.length);
    pushWord(strings.length);
    strings.push(value);
  };
  const pushObject = (object: object, write: () => boolean) => {
    const based = base?.seeds.numbers.get(object) ?? base?.numbers.get(object);
    if (based !== undefined) {
      pushWord(BASE_TAG);
      pushWord(based);
      return true;
    }
    const known = objects.get(object);
    if (known !== undefined) {
      pushWord(REFERENCE_TAG);
      pushWord(known);
      return true;
    }
    objects.set(object, objects.size);
    objectList.push(object);
    return write();
  };
  const pushList = <Item>(list: ArrayLike<Item>, pushItem: (item: Item) => boolean) =>
    pushObject(list, () => {
      pushWord(LIST_TAG);
      pushWord(list.length);
      for (let index = 0; index < list.length; index++) {
        if (!pushItem(list[index])) return false;
      }
      return true;
    });
  const pushInt = (int: number) => {
    pushWord(int);
    return true;
  };
  const pushInts = (ints: ArrayLike<number> | undefined) => {
    if (ints !== undefined) return pushList(ints, pushInt);
    pushWord(UNDEFINED_TAG);
    return true;
  };
  const pushHeader = (flags: number, hash: number, fingerprint: number) => {
    pushWord(flags);
    pushWord(hash);
    pushWord(fingerprint);
  };
  const encodeValues = (values: readonly Value[]) => {
    for (let index = 0; index < values.length; index++) {
      if (!encodeValue(values[index])) return false;
    }
    return true;
  };
  const encodeKeys = (keys: Value[] | undefined) => {
    if (keys === undefined) {
      pushWord(-1);
      return true;
    }
    pushWord(keys.length);
    return encodeValues(keys);
  };
  const encodeValue = (value: Value): boolean => {
    if (typeof value === "boolean") {
      pushWord(value ? TRUE_TAG : FALSE_TAG);
      return true;
    }
    if (typeof value === "number") {
      if ((value | 0) !== value) return false;
      pushWord(INTEGER_TAG);
      pushWord(value);
      return true;
    }
    if (typeof value === "string") {
      pushWord(STRING_TAG);
      pushString(value);
      return true;
    }
    if (value.kind === "ModelValue") {
      pushWord(MODEL_VALUE_TAG);
      pushString(value.name);
      return true;
    }
    if (value.kind === "Interval") {
      pushWord(INTERVAL_TAG);
      pushWord(value.low);
      pushWord(value.high);
      return true;
    }
    if (value.kind === "Set") {
      if (isPlain(value) && Object.keys(value).length !== SET_FIELD_COUNT) return false;
      return pushObject(value, () => {
        pushWord(SET_TAG);
        pushHeader(value.flags, value.hash, value.fingerprint);
        pushWord(value.elements.length);
        return encodeValues(value.elements) && encodeKeys(value.writtenElements);
      });
    }
    if (value instanceof CanonicalPage) return pushObject(value, () => encodePage(value));
    if (value instanceof CanonicalOut) {
      return pushObject(value, () => {
        pushWord(CANONICAL_OUT_TAG);
        return (
          pushInts(getCanonicalOutNumbers(value)) &&
          pushInts(value.log.weakMaps) &&
          pushInts(value.log.weakNodes)
        );
      });
    }
    if (value instanceof TextUnits) {
      if (value.writtenKeys !== undefined) return false;
      return pushObject(value, () => {
        pushWord(TEXT_UNITS_TAG);
        pushHeader(value.flags, value.hash, value.fingerprint);
        pushString(value.text);
        return true;
      });
    }
    if (value.kind === "Function") {
      if (isPlain(value) && Object.keys(value).length !== FUNCTION_FIELD_COUNT) return false;
      return pushObject(value, () => encodeFunction(value));
    }
    const enumerated = value.kind === "LazyFunction" ? value.enumerated : undefined;
    if (
      value.kind !== "LazyFunction" ||
      enumerated === undefined ||
      (allowObservedEnumerated ? "costModel" in value : value.isApplicationObserved) ||
      (value.source !== undefined && !isLazyValueExpanded())
    ) {
      return false;
    }
    return pushObject(value, () => {
      const lengths = value.boundTupleLengths;
      pushWord(LAZY_FUNCTION_TAG);
      pushWord(value.flags ?? 0);
      pushWord(lengths === undefined ? -1 : lengths.length);
      if (lengths !== undefined) {
        for (let index = 0; index < lengths.length; index++) pushWord(lengths[index] ?? -1);
      }
      return encodeFunction(enumerated);
    });
  };
  const encodeFunction = (value: FunctionValue) => {
    const interval = getDomainInterval(value.domain);
    if (
      interval !== undefined &&
      interval.low === 1 &&
      value.functionClass === "tuple" &&
      value.writtenKeys === undefined &&
      (value.flags & VALUE_SCALAR_RANGE) !== 0
    ) {
      const range = value.range;
      const len = range.length;
      if (len > 0 && len <= 256) {
        let isUnits = true;
        for (let i = 0; i < len; i++) {
          const item = range[i];
          if (typeof item !== "number" || (item & 0xffff) !== item) {
            isUnits = false;
            break;
          }
        }
        if (isUnits) {
          pushWord(UNITS_TUPLE_TAG);
          pushHeader(value.flags, value.hash, value.fingerprint);
          pushString(String.fromCharCode(...(range as number[])));
          return true;
        }
      }
    }
    if (interval === undefined && value.functionClass === "record") {
      const domain = value.domain;
      const len = domain.length;
      const shape = value.shape;
      let domainId: number | undefined;
      let domainKey: string | undefined;
      let allStrings = shape > 0;
      if (shape > 0) {
        domainId = recordShapeIds.get(shape);
      } else {
        allStrings = true;
        for (let i = 0; i < len; i++) {
          if (typeof domain[i] !== "string") {
            allStrings = false;
            break;
          }
        }
        if (allStrings) {
          domainKey =
            len === 0 ? "" : len === 1 ? (domain[0] as string) : (domain as string[]).join("\0");
          domainId = recordDomainKeyIds.get(domainKey);
        }
      }
      if (allStrings) {
        if (domainId === undefined) {
          if (shape > 0) {
            domainKey =
              len === 0 ? "" : len === 1 ? (domain[0] as string) : (domain as string[]).join("\0");
            domainId = recordDomainKeyIds.get(domainKey);
            if (domainId !== undefined) {
              recordShapeIds.set(shape, domainId);
            }
          }
        }
        if (domainId !== undefined) {
          pushWord(SHARED_RECORD_REF_TAG);
          pushHeader(value.flags, value.hash, value.fingerprint);
          pushWord(domainId);
          return encodeValues(value.range) && encodeKeys(value.writtenKeys);
        }
        const nextId = recordDomainEntries.length;
        if (shape > 0) recordShapeIds.set(shape, nextId);
        if (domainKey !== undefined) recordDomainKeyIds.set(domainKey, nextId);
        recordDomainEntries.push([shape, domainKey]);
        pushWord(SHARED_RECORD_DEF_TAG);
        pushHeader(value.flags, value.hash, value.fingerprint);
        pushWord(len);
        for (let i = 0; i < len; i++) pushString(domain[i] as string);
        return encodeValues(value.range) && encodeKeys(value.writtenKeys);
      }
    }
    pushWord(interval === undefined ? FUNCTION_TAG : INTERVAL_FUNCTION_TAG);
    pushWord(FUNCTION_CLASSES.indexOf(value.functionClass));
    pushHeader(value.flags, value.hash, value.fingerprint);
    pushWord(value.range.length);
    if (interval !== undefined) {
      pushWord(interval.low);
      pushWord(interval.high);
    }
    if (interval === undefined && !encodeValues(value.domain)) return false;
    return encodeValues(value.range) && encodeKeys(value.writtenKeys);
  };
  const encodePage = (page: CanonicalPage) => {
    if (page.makeRecord !== makeRecord || page.writtenKeys !== undefined) return false;
    pushWord(PAGE_TAG);
    pushWord(FUNCTION_CLASSES.indexOf(page.functionClass));
    pushHeader(page.flags, page.hash, page.fingerprint);
    pushWord(page.made === undefined ? 0 : 1);
    return (
      pushInts(page.edges) &&
      pushInts(page.hashes) &&
      pushInts(page.fingerprints) &&
      pushInts(page.writtenSlots) &&
      pushList(page.locations, pushInts) &&
      pushList(page.plans, pushInts) &&
      pushList(page.sources, encodeValue) &&
      pushList(page.records, (record) => {
        if (record !== undefined) return encodeValue(record);
        pushWord(UNDEFINED_TAG);
        return true;
      })
    );
  };
  return {
    encode: (state, stateBase) => {
      const start = length;
      objects = new Map();
      objectList = [];
      recordShapeIds = new Map();
      recordDomainKeyIds = new Map();
      recordDomainEntries = [];
      base = stateBase;
      for (let index = 0; index < state.length; index++) {
        if (!encodeValue(state[index])) {
          length = start;
          return false;
        }
      }
      count++;
      return true;
    },
    encodeEach: (values) => {
      objects = new Map();
      objectList = [];
      recordShapeIds = new Map();
      recordDomainKeyIds = new Map();
      recordDomainEntries = [];
      base = undefined;
      const kept: number[] = [];
      for (let index = 0; index < values.length; index++) {
        const start = length;
        const known = objectList.length;
        const knownDomains = recordDomainEntries.length;
        if (encodeValue(values[index])) {
          kept.push(index);
          continue;
        }
        length = start;
        for (let object = known; object < objectList.length; object++) {
          objects.delete(objectList[object]);
        }
        objectList.length = known;
        for (let d = knownDomains; d < recordDomainEntries.length; d++) {
          const entry = recordDomainEntries[d];
          if (entry[0] > 0) recordShapeIds.delete(entry[0]);
          if (entry[1] !== undefined) recordDomainKeyIds.delete(entry[1]);
        }
        recordDomainEntries.length = knownDomains;
      }
      count++;
      return kept;
    },
    getObjects: () => objectList,
    getSeeds: () => ({ objects: objectList, numbers: objects }),
    finish: () => ({ words: words.slice(0, length), strings, count }),
  };
};

const isInt32Array = (object: object) => object instanceof Int32Array;

const isObjectValue = (object: object): object is ObjectValue =>
  !Array.isArray(object) && !isInt32Array(object);

export const createStateDecoder =
  (width: number, shareIntBuffers = false) =>
  (encoded: EncodedStates, base?: ObjectBase, objectLists: object[][] = []): Value[][] => {
    const words = encoded.words;
    const strings = encoded.strings;
    const baseSeeds = base?.seeds.objects;
    const baseSeedLen = baseSeeds?.length ?? 0;
    const baseObjects = base?.objects;
    let cursor = 0;
    let objects: object[] = [];
    let recordDomains: string[][] = [];
    let recordShapes: number[] = [];
    const modelValueCache: (Value | undefined)[] = [];
    const readRef = (tag: number): object => {
      const number = words[cursor + 1];
      cursor += 2;
      const object =
        tag === REFERENCE_TAG
          ? objects[number]
          : number < baseSeedLen
            ? baseSeeds?.[number]
            : baseObjects?.[number - baseSeedLen];
      if (object === undefined) {
        throw new TlaError("A state written against a base was read without it.");
      }
      return object;
    };
    const readInts = (): Int32Array | undefined => {
      const tag = words[cursor];
      if (tag === UNDEFINED_TAG) {
        cursor++;
        return undefined;
      }
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!(object instanceof Int32Array)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object;
      }
      const length = words[cursor + 1];
      const start = cursor + 2;
      cursor = start + length;
      const ints = shareIntBuffers ? words.subarray(start, cursor) : words.slice(start, cursor);
      objects.push(ints);
      return ints;
    };
    const readNumbers = (): number[] | undefined => {
      const tag = words[cursor];
      if (tag === UNDEFINED_TAG) {
        cursor++;
        return undefined;
      }
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!Array.isArray(object)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object as number[];
      }
      const length = words[cursor + 1];
      const start = cursor + 2;
      cursor = start + length;
      // eslint-disable-next-line unicorn/no-new-array
      const nums = new Array<number>(length);
      for (let i = 0; i < length; i++) nums[i] = words[start + i];
      objects.push(nums);
      return nums;
    };
    const readNumbersList = (): (number[] | undefined)[] => {
      const tag = words[cursor];
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!Array.isArray(object)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object as (number[] | undefined)[];
      }
      const length = words[cursor + 1];
      cursor += 2;
      // eslint-disable-next-line unicorn/no-new-array
      const list = new Array<number[] | undefined>(length);
      objects.push(list);
      for (let index = 0; index < length; index++) list[index] = readNumbers();
      return list;
    };
    const readIntsList = (): (Int32Array | undefined)[] => {
      const tag = words[cursor];
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!Array.isArray(object)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object as (Int32Array | undefined)[];
      }
      const length = words[cursor + 1];
      cursor += 2;
      // eslint-disable-next-line unicorn/no-new-array
      const list = new Array<Int32Array | undefined>(length);
      objects.push(list);
      for (let index = 0; index < length; index++) list[index] = readInts();
      return list;
    };
    const readValuesList = (): Value[] => {
      const tag = words[cursor];
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!Array.isArray(object)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object as Value[];
      }
      const length = words[cursor + 1];
      cursor += 2;
      // eslint-disable-next-line unicorn/no-new-array
      const list = new Array<Value>(length);
      objects.push(list);
      for (let index = 0; index < length; index++) list[index] = decodeValue();
      return list;
    };
    const readRecordsList = (): (Value | undefined)[] => {
      const tag = words[cursor];
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!Array.isArray(object)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object as (Value | undefined)[];
      }
      const length = words[cursor + 1];
      cursor += 2;
      // eslint-disable-next-line unicorn/no-new-array
      const list = new Array<Value | undefined>(length);
      objects.push(list);
      for (let index = 0; index < length; index++) {
        if (words[cursor] !== UNDEFINED_TAG) {
          list[index] = decodeValue();
        } else {
          cursor++;
          list[index] = undefined;
        }
      }
      return list;
    };
    const decodeValues = (length: number) => {
      // eslint-disable-next-line unicorn/no-new-array
      const values = new Array<Value>(length);
      for (let index = 0; index < length; index++) values[index] = decodeValue();
      return values;
    };
    const decodeKeys = () => {
      const length = words[cursor++];
      return length === -1 ? undefined : decodeValues(length);
    };
    const decodeFunction = (tag: number) => {
      if (tag === SHARED_RECORD_REF_TAG) {
        const flags = words[cursor++];
        const hash = words[cursor++];
        const fingerprint = words[cursor++];
        const domainId = words[cursor++];
        const domain = recordDomains[domainId];
        const shape = recordShapes[domainId];
        const value = createSortedRecord(domain, decodeValues(domain.length), shape);
        value.flags = flags;
        value.hash = hash;
        value.fingerprint = fingerprint;
        value.writtenKeys = decodeKeys();
        return value;
      }
      if (tag === SHARED_RECORD_DEF_TAG) {
        const flags = words[cursor++];
        const hash = words[cursor++];
        const fingerprint = words[cursor++];
        const len = words[cursor++];
        // eslint-disable-next-line unicorn/no-new-array
        const domain = new Array<string>(len);
        for (let i = 0; i < len; i++) domain[i] = strings[words[cursor++]];
        const shape = getRecordShape(domain);
        recordDomains.push(domain);
        recordShapes.push(shape);
        const value = createSortedRecord(domain, decodeValues(len), shape);
        value.flags = flags;
        value.hash = hash;
        value.fingerprint = fingerprint;
        value.writtenKeys = decodeKeys();
        return value;
      }
      if (tag === UNITS_TUPLE_TAG) {
        const flags = words[cursor++];
        const hash = words[cursor++];
        const fingerprint = words[cursor++];
        const text = strings[words[cursor++]];
        const len = text.length;
        // eslint-disable-next-line unicorn/no-new-array
        const range = new Array<number>(len);
        for (let i = 0; i < len; i++) range[i] = text.charCodeAt(i);
        const value = createScalarTuple(range);
        value.flags = flags;
        value.hash = hash;
        value.fingerprint = fingerprint;
        return value;
      }
      const functionClass = FUNCTION_CLASSES[words[cursor++]];
      const flags = words[cursor++];
      const hash = words[cursor++];
      const fingerprint = words[cursor++];
      const length = words[cursor++];
      const domain =
        tag === INTERVAL_FUNCTION_TAG
          ? getDomainOfInterval({ kind: "Interval", low: words[cursor++], high: words[cursor++] })
          : decodeValues(length);
      const value = setFunctionClass(
        createSortedFunction(domain, decodeValues(length)),
        functionClass,
      );
      value.flags = flags;
      value.hash = hash;
      value.fingerprint = fingerprint;
      value.writtenKeys = decodeKeys();
      return value;
    };
    const decodePage = () => {
      const functionClass = FUNCTION_CLASSES[words[cursor++]];
      const flags = words[cursor++];
      const hash = words[cursor++];
      const fingerprint = words[cursor++];
      const isMade = words[cursor++] === 1;
      const edges = readInts() ?? new Int32Array(0);
      const hashes = readInts() ?? new Int32Array(0);
      const fingerprints = readInts() ?? new Int32Array(0);
      const writtenSlots = readInts();
      const locations = shareIntBuffers ? readIntsList() : readNumbersList();
      const plans = readIntsList();
      const sources = readValuesList();
      const records = readRecordsList();
      const page = new CanonicalPage(
        edges,
        locations,
        plans,
        sources,
        records,
        hashes,
        fingerprints,
        hash,
        makeRecord,
        writtenSlots,
      );
      page.functionClass = functionClass;
      page.flags = flags;
      page.fingerprint = fingerprint;
      if (isMade) page.made = page.range;
      return page;
    };
    const decodeObject = (tag: number): ObjectValue => {
      if (tag === BASE_TAG || tag === REFERENCE_TAG) {
        const object = readRef(tag);
        if (!isObjectValue(object)) {
          throw new TlaError("A state refers to an object of another kind than it holds there.");
        }
        return object;
      }
      const slot = objects.length;
      objects.push(PENDING);
      cursor++;
      if (tag === SHARED_RECORD_REF_TAG) {
        const flags = words[cursor++];
        const hash = words[cursor++];
        const fingerprint = words[cursor++];
        const domainId = words[cursor++];
        const domain = recordDomains[domainId];
        const len = domain.length;
        // eslint-disable-next-line unicorn/no-new-array
        const range = new Array<Value>(len);
        for (let i = 0; i < len; i++) range[i] = decodeValue();
        const fn = createSortedRecord(domain, range, recordShapes[domainId]);
        fn.flags = flags;
        fn.hash = hash;
        fn.fingerprint = fingerprint;
        const keysLen = words[cursor++];
        if (keysLen !== -1) fn.writtenKeys = decodeValues(keysLen);
        objects[slot] = fn;
        return fn;
      }
      if (tag === SET_TAG) {
        const set = createSortedSet([]);
        objects[slot] = set;
        set.flags = words[cursor++];
        set.hash = words[cursor++];
        set.fingerprint = words[cursor++];
        set.elements = decodeValues(words[cursor++]);
        set.writtenElements = decodeKeys();
        return set;
      }
      if (tag === TEXT_UNITS_TAG) {
        const flags = words[cursor++];
        const hash = words[cursor++];
        const fingerprint = words[cursor++];
        const value = new TextUnits(strings[words[cursor++]]);
        objects[slot] = value;
        value.flags = flags;
        value.hash = hash;
        value.fingerprint = fingerprint;
        return value;
      }
      if (tag === PAGE_TAG) {
        const page = decodePage();
        objects[slot] = page;
        return page;
      }
      if (tag === CANONICAL_OUT_TAG) {
        const numbers = readInts() ?? new Int32Array(4);
        const weakMaps = readInts() ?? new Int32Array(0);
        const out = createCanonicalOut(numbers, weakMaps, readInts() ?? new Int32Array(0));
        objects[slot] = out;
        return out;
      }
      if (tag !== LAZY_FUNCTION_TAG) {
        const fn = decodeFunction(tag);
        objects[slot] = fn;
        return fn;
      }
      const flags = words[cursor++];
      const count = words[cursor++];
      const boundTupleLengths =
        count === -1
          ? undefined
          : Array.from({ length: count }, () => {
              const length = words[cursor++];
              return length === -1 ? undefined : length;
            });
      const enumerated = decodeFunction(words[cursor++]);
      const lazy: LazyFunctionValue = {
        kind: "LazyFunction",
        domain: getDomain(enumerated),
        source: undefined,
        boundTupleLengths,
        isApplicationObserved: false,
        apply: (argument) => applyFunction(enumerated, argument),
        enumerated,
        flags,
      };
      objects[slot] = lazy;
      return lazy;
    };
    const decodeValue = (): Value => {
      const tag = words[cursor];
      switch (tag) {
        case FALSE_TAG:
          cursor++;
          return false;
        case TRUE_TAG:
          cursor++;
          return true;
        case INTEGER_TAG:
          cursor += 2;
          return words[cursor - 1];
        case STRING_TAG:
          cursor += 2;
          return strings[words[cursor - 1]];
        case MODEL_VALUE_TAG: {
          const strId = words[cursor + 1];
          cursor += 2;
          let mv = modelValueCache[strId];
          if (mv === undefined) {
            mv = createModelValue(strings[strId]);
            modelValueCache[strId] = mv;
          }
          return mv;
        }
        case INTERVAL_TAG:
          cursor += 3;
          return { kind: "Interval", low: words[cursor - 2], high: words[cursor - 1] };
        default:
          return decodeObject(tag);
      }
    };
    return Array.from({ length: encoded.count }, () => {
      objects = [];
      recordDomains = [];
      recordShapes = [];
      const state = decodeValues(width);
      attachWalkLogs(state);
      objectLists.push(objects);
      return state;
    });
  };
