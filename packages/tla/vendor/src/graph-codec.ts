import { TlaGraphError } from "./errors";
import { DeferredOperatorDefinition } from "./lazy-body";
import { TokenLocation, TokenRange, type PositionTable } from "./source-location";
import { getPresent } from "./get-present";

const UNDEFINED = 0;
const NULL = 1;
const FALSE = 2;
const TRUE = 3;
const NUMBER = 4;
const STRING = 5;
const REFERENCE = 6;
const OBJECT = 7;
const ARRAY = 8;
const MAP = 9;
const SET = 10;
const BIGINT = 11;
const SHARED = 12;
const INT32_ARRAY = 13;
const UINT32_ARRAY = 14;
const UINT8_ARRAY = 15;
const DEFERRED = 16;
const LOCAL = 17;
const LOCATION = 18;
const BYTES = 19;
const RANGE = 20;
const LAZY_REF = 21;
const STRING_ARRAY = 22;
const STRING_INT_MAP = 23;
const SMALL_START = 24;
const BYTES_LENGTH = 32;
const SMALL_END = 1 << 28;

const DIGITS = Array.from({ length: 65 }, (_value, index) => String.fromCharCode(35 + index))
  .filter((character) => character !== "\\")
  .join("");
const DIGIT_VALUES = new Int8Array(128).fill(-1);
for (let digit = 0; digit < 64; digit++) DIGIT_VALUES[DIGITS.charCodeAt(digit)] = digit;

export interface EncodedGraph {
  tables: [
    strings: string[],
    shapes: string[][],
    numbers: number[] | Float64Array,
    segments?: number[] | Int32Array,
    deferredShapes?: number[],
    lazyPool?: number[] | Int32Array,
  ];
  stream: string;
  bytes?: string;
  streamBytes?: Uint8Array;
  isBinaryStream?: boolean;
  rawBytes?: Uint8Array;
}

export interface BinaryStreamConversion {
  bytes: Uint8Array;
  starts: number[] | undefined;
  lazyStarts: number[] | undefined;
}

export interface AsciiStreamConversion {
  stream: string;
  starts: number[] | undefined;
  lazyStarts: number[] | undefined;
}

export const convertStreamToBinary = (
  stream: string,
  segmentStarts?: number[] | Int32Array,
  lazyPoolStarts?: number[] | Int32Array,
): BinaryStreamConversion => {
  const out = new Uint8Array(stream.length);
  const starts = segmentStarts === undefined ? undefined : Array.from(segmentStarts);
  const lazyStarts = lazyPoolStarts === undefined ? undefined : Array.from(lazyPoolStarts);
  let startIndex = 0;
  let nextStart = segmentStarts !== undefined && segmentStarts.length > 0 ? segmentStarts[0] : -1;
  let lazyIndex = 0;
  let nextLazy = lazyPoolStarts !== undefined && lazyPoolStarts.length > 0 ? lazyPoolStarts[0] : -1;
  let pos = 0;
  let outPos = 0;
  const len = stream.length;
  while (pos < len) {
    if (pos === nextStart && starts !== undefined && segmentStarts !== undefined) {
      while (startIndex < segmentStarts.length && segmentStarts[startIndex] === pos) {
        starts[startIndex++] = outPos;
      }
      nextStart = startIndex < segmentStarts.length ? segmentStarts[startIndex] : -1;
    }
    if (pos === nextLazy && lazyStarts !== undefined && lazyPoolStarts !== undefined) {
      while (lazyIndex < lazyPoolStarts.length && lazyPoolStarts[lazyIndex] === pos) {
        lazyStarts[lazyIndex++] = outPos;
      }
      nextLazy = lazyIndex < lazyPoolStarts.length ? lazyPoolStarts[lazyIndex] : -1;
    }
    let digit = DIGIT_VALUES[stream.charCodeAt(pos++)];
    let value: number;
    if (digit < 32) {
      value = digit;
    } else {
      value = digit & 31;
      digit = DIGIT_VALUES[stream.charCodeAt(pos++)];
      value |= (digit & 31) << 5;
      if (digit >= 32) {
        for (let scale = 1024; ; scale *= 32) {
          digit = DIGIT_VALUES[stream.charCodeAt(pos++)];
          value += (digit & 31) * scale;
          if (digit < 32) break;
        }
      }
    }
    if (value < 128) {
      out[outPos++] = value;
    } else {
      let rest = value;
      while (rest >= 128) {
        out[outPos++] = (rest & 127) | 128;
        rest = Math.floor(rest / 128);
      }
      out[outPos++] = rest;
    }
  }
  while (starts !== undefined && segmentStarts !== undefined && startIndex < segmentStarts.length) {
    starts[startIndex++] = outPos;
  }
  while (
    lazyStarts !== undefined &&
    lazyPoolStarts !== undefined &&
    lazyIndex < lazyPoolStarts.length
  ) {
    lazyStarts[lazyIndex++] = outPos;
  }
  return { bytes: out.subarray(0, outPos), starts, lazyStarts };
};

export const convertBinaryToAsciiStream = (
  bytes: Uint8Array,
  segmentStarts?: number[] | Int32Array,
  lazyPoolStarts?: number[] | Int32Array,
): AsciiStreamConversion => {
  const digits: string[] = [];
  const starts = segmentStarts === undefined ? undefined : Array.from(segmentStarts);
  const lazyStarts = lazyPoolStarts === undefined ? undefined : Array.from(lazyPoolStarts);
  let startIndex = 0;
  let nextStart = segmentStarts !== undefined && segmentStarts.length > 0 ? segmentStarts[0] : -1;
  let lazyIndex = 0;
  let nextLazy = lazyPoolStarts !== undefined && lazyPoolStarts.length > 0 ? lazyPoolStarts[0] : -1;
  let pos = 0;
  const len = bytes.length;
  while (pos < len) {
    if (pos === nextStart && starts !== undefined && segmentStarts !== undefined) {
      while (startIndex < segmentStarts.length && segmentStarts[startIndex] === pos) {
        starts[startIndex++] = digits.length;
      }
      nextStart = startIndex < segmentStarts.length ? segmentStarts[startIndex] : -1;
    }
    if (pos === nextLazy && lazyStarts !== undefined && lazyPoolStarts !== undefined) {
      while (lazyIndex < lazyPoolStarts.length && lazyPoolStarts[lazyIndex] === pos) {
        lazyStarts[lazyIndex++] = digits.length;
      }
      nextLazy = lazyIndex < lazyPoolStarts.length ? lazyPoolStarts[lazyIndex] : -1;
    }
    const b = bytes[pos++];
    let value: number;
    if (b < 128) {
      value = b;
    } else {
      value = b & 127;
      let mult = 128;
      for (;;) {
        const byte = bytes[pos++];
        if (byte < 128) {
          value += byte * mult;
          break;
        }
        value += (byte & 127) * mult;
        mult *= 128;
      }
    }
    for (let rest = value; ; rest = Math.floor(rest / 32)) {
      const isLast = rest < 32;
      digits.push(DIGITS[(rest % 32) + (isLast ? 0 : 32)]);
      if (isLast) break;
    }
  }
  while (starts !== undefined && segmentStarts !== undefined && startIndex < segmentStarts.length) {
    starts[startIndex++] = digits.length;
  }
  while (
    lazyStarts !== undefined &&
    lazyPoolStarts !== undefined &&
    lazyIndex < lazyPoolStarts.length
  ) {
    lazyStarts[lazyIndex++] = digits.length;
  }
  return { stream: digits.join(""), starts, lazyStarts };
};

export class LazyBox<Value> {
  readonly value: Value;
  constructor(value: Value) {
    this.value = value;
  }
}

export const lazyValue = <Value>(value: Value) => new LazyBox(value);

export class LazyCell<Value> {
  readonly #decode: (segment: number) => unknown;
  readonly segment: number;

  constructor(decode: (segment: number) => unknown, segment: number) {
    this.#decode = decode;
    this.segment = segment;
  }

  get(): Value {
    return this.#decode(this.segment) as Value;
  }
}

type IsDeferred = (holder: object, key: string) => boolean;

const isObject = (value: unknown) => typeof value === "object" && value !== null;

const getChildren = (value: object): unknown[] =>
  value instanceof LazyBox
    ? [value.value]
    : value instanceof TokenLocation || value instanceof TokenRange
      ? [value.table]
      : Array.isArray(value)
        ? value
        : value instanceof Map
          ? [...value].flat()
          : value instanceof Set
            ? [...value]
            : Object.values(value);

export const encodeGraph = (root: unknown, isDeferred: IsDeferred = () => false): EncodedGraph => {
  const strings: string[] = [];
  const stringIds = new Map<string, number>();
  const shapes: string[][] = [];
  const shapeIds = new Map<string, number>();
  const numbers: number[] = [];
  const numberIds = new Map<number, number>();
  const stream: number[] = [];
  const byteArrays: { offset: number; bytes: Uint8Array }[] = [];
  let byteLength = 0;
  const counts = new Map<object, number>();
  const pending = isObject(root) ? [root] : [];
  while (pending.length > 0) {
    const value = getPresent(pending.pop());
    const seen = counts.get(value) ?? 0;
    counts.set(value, seen + 1);
    if (seen > 0) continue;
    for (const child of getChildren(value)) {
      if (isObject(child)) pending.push(child);
    }
  }
  const isDeferredValue = (holder: object, key: string, value: unknown) =>
    isObject(value) &&
    counts.get(value) === 1 &&
    Object.getPrototypeOf(holder) === Object.prototype &&
    isDeferred(holder, key);
  const owners = new Map<object, unknown>();
  const pool = new Set<object>();
  const owned: [value: object, owner: unknown][] = [];
  const addOwned = (value: unknown, owner: unknown) => {
    if (isObject(value)) owned.push([value, owner]);
  };
  addOwned(root, root);
  while (owned.length > 0) {
    const [value, owner] = getPresent(owned.pop());
    const known = owners.get(value);
    if (known !== undefined) {
      if (known !== owner) pool.add(value);
      continue;
    }
    owners.set(value, owner);
    if (value instanceof LazyBox) {
      addOwned(value.value, value.value);
    } else if (Object.getPrototypeOf(value) === Object.prototype) {
      for (const key of Object.keys(value)) {
        const child = Reflect.get(value, key);
        addOwned(child, isDeferredValue(value, key, child) ? child : owner);
      }
    } else {
      for (const child of getChildren(value)) addOwned(child, owner);
    }
  }
  const inRoot = new Set<object>();
  const rootPending: unknown[] = [root];
  while (rootPending.length > 0) {
    const value = rootPending.pop();
    if (typeof value !== "object" || value === null || value instanceof LazyBox) continue;
    if (inRoot.has(value)) continue;
    inRoot.add(value);
    if (Object.getPrototypeOf(value) === Object.prototype) {
      for (const key of Object.keys(value)) {
        const child = Reflect.get(value, key);
        if (!isDeferredValue(value, key, child)) rootPending.push(child);
      }
    } else {
      for (const child of getChildren(value)) rootPending.push(child);
    }
  }
  const eagerPool: object[] = [];
  const eagerPooled = new Set<object>();
  const lazyPool: object[] = [];
  const lazyPooled = new Set<object>();
  for (const item of pool) {
    if (inRoot.has(item)) {
      eagerPooled.add(item);
      eagerPool.push(item);
    } else {
      lazyPooled.add(item);
      lazyPool.push(item);
    }
  }
  for (let poolIndex = 0; poolIndex < lazyPool.length; poolIndex++) {
    const item = lazyPool[poolIndex];
    const localCounts = new Map<object, number>();
    const walk: unknown[] = [];
    const enqueueChildren = (node: object) => {
      if (Object.getPrototypeOf(node) === Object.prototype) {
        for (const key of Object.keys(node)) {
          const child = Reflect.get(node, key);
          if (!isDeferredValue(node, key, child)) walk.push(child);
        }
      } else {
        for (const child of getChildren(node)) walk.push(child);
      }
    };
    enqueueChildren(item);
    while (walk.length > 0) {
      const value = walk.pop();
      if (typeof value !== "object" || value === null || value instanceof LazyBox) continue;
      if (eagerPooled.has(value) || lazyPooled.has(value)) continue;
      const seen = localCounts.get(value) ?? 0;
      localCounts.set(value, seen + 1);
      if (seen === 0) enqueueChildren(value);
    }
    for (const [descendant, localCount] of localCounts) {
      if (localCount < (counts.get(descendant) ?? 0)) {
        if (inRoot.has(descendant)) {
          if (!eagerPooled.has(descendant)) {
            eagerPooled.add(descendant);
            eagerPool.push(descendant);
            pool.add(descendant);
          }
        } else if (!lazyPooled.has(descendant)) {
          lazyPooled.add(descendant);
          lazyPool.push(descendant);
          pool.add(descendant);
        }
      }
    }
  }
  if (lazyPool.length > 0) {
    const state = new Map<object, number>();
    const cyclic = new Set<object>();
    const visit = (node: object): boolean => {
      const visitState = state.get(node);
      if (visitState === 1) return true;
      if (visitState === 2) return false;
      state.set(node, 1);
      const stack: unknown[] = [];
      const pushChildren = (target: object) => {
        if (Object.getPrototypeOf(target) === Object.prototype) {
          for (const key of Object.keys(target)) {
            const child = Reflect.get(target, key);
            if (!isDeferredValue(target, key, child)) stack.push(child);
          }
        } else {
          for (const child of getChildren(target)) stack.push(child);
        }
      };
      pushChildren(node);
      const visitedLocal = new Set<object>();
      let hasCycle = false;
      while (stack.length > 0) {
        const child = stack.pop();
        if (typeof child !== "object" || child === null || child instanceof LazyBox) continue;
        if (eagerPooled.has(child)) continue;
        if (lazyPooled.has(child)) {
          if (visit(child)) {
            hasCycle = true;
            cyclic.add(child);
          }
          continue;
        }
        if (!visitedLocal.has(child)) {
          visitedLocal.add(child);
          pushChildren(child);
        }
      }
      state.set(node, 2);
      if (hasCycle) cyclic.add(node);
      return hasCycle;
    };
    for (const item of lazyPool) visit(item);
    if (cyclic.size > 0) {
      let writeIndex = 0;
      for (let poolIndex = 0; poolIndex < lazyPool.length; poolIndex++) {
        const item = lazyPool[poolIndex];
        if (cyclic.has(item)) {
          lazyPooled.delete(item);
          if (!eagerPooled.has(item)) {
            eagerPooled.add(item);
            eagerPool.push(item);
          }
        } else {
          lazyPool[writeIndex++] = item;
        }
      }
      lazyPool.length = writeIndex;
    }
  }
  const segments: unknown[] = [];
  const segmentStarts: number[] = [];
  const lazyPoolStarts: number[] = [];
  const deferredShapes = new Set<number>();
  const sharedIds = new Map<object, number>();
  const lazyPoolIds = new Map<object, number>();
  for (let poolIndex = 0; poolIndex < lazyPool.length; poolIndex++)
    lazyPoolIds.set(lazyPool[poolIndex], poolIndex);
  let localIds: Map<object, number> | undefined;
  let currentLazyPool: object | undefined;
  const getNumberId = (value: number) => {
    const known = numberIds.get(value);
    if (known !== undefined) return known;
    numberIds.set(value, numbers.length);
    numbers.push(value);
    return numbers.length - 1;
  };
  const getStringId = (text: string) => {
    const known = stringIds.get(text);
    if (known !== undefined) return known;
    stringIds.set(text, strings.length);
    strings.push(text);
    return strings.length - 1;
  };
  const getShapeId = (keys: string[]) => {
    const key = JSON.stringify(keys);
    const known = shapeIds.get(key);
    if (known !== undefined) return known;
    shapeIds.set(key, shapes.length);
    shapes.push(keys);
    return shapes.length - 1;
  };
  const write = (value: unknown): void => {
    switch (typeof value) {
      case "undefined":
        stream.push(UNDEFINED);
        return;
      case "boolean":
        stream.push(value ? TRUE : FALSE);
        return;
      case "number":
        if (!Number.isFinite(value) || Object.is(value, -0)) {
          throw new TlaGraphError(
            `A graph can't hold the number ${Object.is(value, -0) ? "-0" : value}`,
          );
        }
        if (Number.isInteger(value) && value >= 0 && value < SMALL_END - SMALL_START) {
          stream.push(value + SMALL_START);
          return;
        }
        stream.push(NUMBER, getNumberId(value));
        return;
      case "string":
        stream.push(STRING, getStringId(value));
        return;
      case "bigint":
        stream.push(BIGINT, getStringId(String(value)));
        return;
      case "object":
        break;
      default:
        throw new TlaGraphError(`A graph can't hold a ${typeof value}`);
    }
    if (value === null) {
      stream.push(NULL);
      return;
    }
    if (value instanceof LazyBox) {
      stream.push(DEFERRED, segments.push(value.value) - 1);
      return;
    }
    if (value !== currentLazyPool) {
      const lazyId = lazyPoolIds.get(value);
      if (lazyId !== undefined) {
        stream.push(LAZY_REF, lazyId);
        return;
      }
    }
    const known = sharedIds.get(value);
    if (known !== undefined) {
      stream.push(REFERENCE, known);
      return;
    }
    const local = localIds?.get(value);
    if (local !== undefined) {
      stream.push(LOCAL, local);
      return;
    }
    if (value !== currentLazyPool && (counts.get(value) ?? 0) > 1) {
      if (localIds && !pool.has(value)) localIds.set(value, localIds.size);
      else sharedIds.set(value, sharedIds.size);
      stream.push(SHARED);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Array.prototype && Array.isArray(value)) {
      if (value.length >= 4) {
        let isAllStrings = true;
        for (let index = 0; index < value.length; index++) {
          if (typeof value[index] !== "string") {
            isAllStrings = false;
            break;
          }
        }
        if (isAllStrings) {
          stream.push(STRING_ARRAY, value.length);
          for (let index = 0; index < value.length; index++) {
            stream.push(getStringId(value[index]));
          }
          return;
        }
      }
      stream.push(ARRAY, value.length);
      for (let index = 0; index < value.length; index++) write(value[index]);
      return;
    }
    if (prototype === Map.prototype && value instanceof Map) {
      if (value.size >= 4) {
        let isStringIntMap = true;
        for (const [key, item] of value) {
          if (
            typeof key !== "string" ||
            typeof item !== "number" ||
            !Number.isInteger(item) ||
            item < 0 ||
            item >= SMALL_END - SMALL_START
          ) {
            isStringIntMap = false;
            break;
          }
        }
        if (isStringIntMap) {
          stream.push(STRING_INT_MAP, value.size);
          for (const [key, item] of value) {
            stream.push(getStringId(key), item);
          }
          return;
        }
      }
      stream.push(MAP, value.size);
      for (const [key, item] of value) {
        write(key);
        write(item);
      }
      return;
    }
    if (prototype === Set.prototype && value instanceof Set) {
      stream.push(SET, value.size);
      for (const item of value) write(item);
      return;
    }
    if (
      value instanceof Int32Array ||
      value instanceof Uint32Array ||
      value instanceof Uint8Array
    ) {
      const tag =
        value instanceof Int32Array
          ? INT32_ARRAY
          : value instanceof Uint32Array
            ? UINT32_ARRAY
            : UINT8_ARRAY;
      if (value.length >= BYTES_LENGTH) {
        const offset = Math.ceil(byteLength / 4) * 4;
        byteArrays.push({
          offset,
          bytes: new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        });
        byteLength = offset + value.byteLength;
        stream.push(BYTES, tag, offset, value.length);
        return;
      }
      stream.push(tag, value.length);
      for (let index = 0; index < value.length; index++) write(value[index]);
      return;
    }
    if (value instanceof TokenLocation) {
      stream.push(LOCATION);
      write(value.line);
      write(value.column);
      write(value.table);
      write(value.startToken + 1);
      write(value.endToken + 1);
      return;
    }
    if (value instanceof TokenRange) {
      stream.push(RANGE);
      write(value.module);
      write(value.table);
      write(value.startToken);
      write(value.endToken);
      return;
    }
    if (prototype !== Object.prototype) throw new TlaGraphError("A graph holds only plain objects");
    const keys = Object.keys(value);
    const shape = getShapeId(keys);
    stream.push(OBJECT, shape);
    for (const key of keys) {
      const child = Reflect.get(value, key);
      if (isDeferredValue(value, key, child)) {
        deferredShapes.add(shape);
        stream.push(DEFERRED, segments.push(child) - 1);
      } else {
        write(child);
      }
    }
  };
  stream.push(eagerPool.length);
  for (let index = 0; index < eagerPool.length; index++) write(eagerPool[index]);
  write(root);
  for (let segment = 0; segment < segments.length; segment++) {
    localIds = new Map();
    segmentStarts.push(stream.length);
    write(segments[segment]);
  }
  for (let index = 0; index < lazyPool.length; index++) {
    localIds = new Map();
    lazyPoolStarts.push(stream.length);
    currentLazyPool = lazyPool[index];
    write(currentLazyPool);
  }
  currentLazyPool = undefined;
  const bytes = new Uint8Array(byteLength);
  for (const array of byteArrays) bytes.set(array.bytes, array.offset);
  const digits: string[] = [];
  const starts: number[] = [];
  const lazyStarts: number[] = [];
  for (let index = 0; index < stream.length; index++) {
    const value = stream[index];
    while (starts.length < segmentStarts.length && index === segmentStarts[starts.length]) {
      starts.push(digits.length);
    }
    while (
      lazyStarts.length < lazyPoolStarts.length &&
      index === lazyPoolStarts[lazyStarts.length]
    ) {
      lazyStarts.push(digits.length);
    }
    for (let rest = value; ; rest = Math.floor(rest / 32)) {
      const isLast = rest < 32;
      digits.push(DIGITS[(rest % 32) + (isLast ? 0 : 32)]);
      if (isLast) break;
    }
  }
  while (starts.length < segmentStarts.length) starts.push(digits.length);
  while (lazyStarts.length < lazyPoolStarts.length) lazyStarts.push(digits.length);
  const tables: EncodedGraph["tables"] =
    segments.length === 0 && lazyStarts.length === 0
      ? [strings, shapes, numbers]
      : lazyStarts.length === 0
        ? [strings, shapes, numbers, starts, [...deferredShapes]]
        : [strings, shapes, numbers, starts, [...deferredShapes], lazyStarts];
  return {
    tables,
    stream: digits.join(""),
    ...(byteLength === 0 ? {} : { bytes: bytes.toBase64() }),
  };
};

const isPositionTable = (value: unknown): value is PositionTable =>
  isObject(value) && "lines" in value && value.lines instanceof Int32Array;

export interface GraphReviver {
  keys: readonly string[];
  revive: (object: object) => unknown;
}

export interface DecodeGraphOptions {
  onDeferred?: (object: object, key: string, value: unknown) => void;
  deferredObjects?: Set<object>;
}

interface DeferredKeyEntry {
  descriptor: PropertyDescriptor;
  segments: WeakMap<object, number>;
  values: WeakMap<object, unknown>;
}

const OPERATOR_DEF_SHAPE_KEY =
  "kind\0name\0params\0head\0body\0bodyRange\0isLocal\0isRecursive\0location";
const PARAM_SHAPE_KEY = "name\0arity\0location";
const DEF_UNIT_SHAPE_KEY = "kind\0definition";
const REC_UNIT_SHAPE_KEY = "kind\0declarations\0location";

type ShapeMaker = (read: () => unknown) => object;
type SharedShapeMaker = (read: () => unknown, local: unknown[]) => object;

const cachedTemplates = new Map<string, object>();
const cachedMakers = new Map<string, ShapeMaker>();
const cachedSharedMakers = new Map<string, SharedShapeMaker>();

const registerStaticMaker = (keys: readonly string[], maker: ShapeMaker): void => {
  cachedMakers.set(JSON.stringify(keys), maker);
};

const registerStaticSharedMaker = (keys: readonly string[], maker: SharedShapeMaker): void => {
  cachedSharedMakers.set(JSON.stringify(keys), maker);
};

// Pre-register all fixed AST/runtime shapes from dist/js-tla-runtime.json so startup runs zero `new Function` calls.
registerStaticMaker(["module", "lines", "columns", "endColumns"], (r) => ({
  module: r(),
  lines: r(),
  columns: r(),
  endColumns: r(),
}));
registerStaticSharedMaker(["module", "lines", "columns", "endColumns"], (r, l) => {
  const o = {
    module: undefined as unknown,
    lines: undefined as unknown,
    columns: undefined as unknown,
    endColumns: undefined as unknown,
  };
  l.push(o);
  o.module = r();
  o.lines = r();
  o.columns = r();
  o.endColumns = r();
  return o;
});
registerStaticMaker(["name", "arity", "location"], (r) => ({
  name: r(),
  arity: r(),
  location: r(),
}));
registerStaticSharedMaker(["name", "arity", "location"], (r, l) => {
  const o = {
    name: undefined as unknown,
    arity: undefined as unknown,
    location: undefined as unknown,
  };
  l.push(o);
  o.name = r();
  o.arity = r();
  o.location = r();
  return o;
});
registerStaticMaker(["line", "column", "range"], (r) => ({ line: r(), column: r(), range: r() }));
registerStaticMaker(["modules"], (r) => ({ modules: r() }));
registerStaticMaker(
  [
    "name",
    "text",
    "module",
    "levels",
    "texts",
    "values",
    "facts",
    "hasLetInstances",
    "hasRuntimeVariables",
    "viewTables",
  ],
  (r) => ({
    name: r(),
    text: r(),
    module: r(),
    levels: r(),
    texts: r(),
    values: r(),
    facts: r(),
    hasLetInstances: r(),
    hasRuntimeVariables: r(),
    viewTables: r(),
  }),
);
registerStaticMaker(
  [
    "name",
    "modules",
    "extends",
    "extendsRanges",
    "constants",
    "variables",
    "definitions",
    "instances",
    "assumptions",
    "location",
    "theorems",
    "uses",
    "units",
    "hasRecursiveLet",
    "recordFields",
  ],
  (r) => ({
    name: r(),
    modules: r(),
    extends: r(),
    extendsRanges: r(),
    constants: r(),
    variables: r(),
    definitions: r(),
    instances: r(),
    assumptions: r(),
    location: r(),
    theorems: r(),
    uses: r(),
    units: r(),
    hasRecursiveLet: r(),
    recordFields: r(),
  }),
);
registerStaticMaker(
  ["kind", "name", "params", "head", "body", "bodyRange", "isLocal", "isRecursive", "location"],
  (r) => ({
    kind: r(),
    name: r(),
    params: r(),
    head: r(),
    body: r(),
    bodyRange: r(),
    isLocal: r(),
    isRecursive: r(),
    location: r(),
  }),
);
registerStaticMaker(["kind", "definition"], (r) => ({ kind: r(), definition: r() }));
registerStaticMaker(["kind", "declarations", "location"], (r) => ({
  kind: r(),
  declarations: r(),
  location: r(),
}));
registerStaticMaker(["parsed", "strings"], (r) => ({ parsed: r(), strings: r() }));
registerStaticMaker(["parsed", "strings", "parsedIndex"], (r) => ({
  parsed: r(),
  strings: r(),
  parsedIndex: r(),
}));
registerStaticMaker(
  [
    "words",
    "definitionSlots",
    "rows",
    "isWide",
    "calleeNames",
    "edgeStarts",
    "edgeNameIds",
    "edgeFlags",
    "owners",
    "letStarts",
    "letParents",
    "letEffects",
  ],
  (r) => ({
    words: r(),
    definitionSlots: r(),
    rows: r(),
    isWide: r(),
    calleeNames: r(),
    edgeStarts: r(),
    edgeNameIds: r(),
    edgeFlags: r(),
    owners: r(),
    letStarts: r(),
    letParents: r(),
    letEffects: r(),
  }),
);
registerStaticMaker(
  [
    "nameIds",
    "prefixBits",
    "minNameLen",
    "maxNameLen",
    "nameUnitOffsets",
    "nameUnitData",
    "unitNameOffsets",
    "unitNameData",
    "unitReadOffsets",
    "unitReadData",
    "rootReadIds",
    "lineUnits",
    "unitStarts",
    "unitTokenStarts",
    "isStoodIn",
  ],
  (r) => ({
    nameIds: r(),
    prefixBits: r(),
    minNameLen: r(),
    maxNameLen: r(),
    nameUnitOffsets: r(),
    nameUnitData: r(),
    unitNameOffsets: r(),
    unitNameData: r(),
    unitReadOffsets: r(),
    unitReadData: r(),
    rootReadIds: r(),
    lineUnits: r(),
    unitStarts: r(),
    unitTokenStarts: r(),
    isStoodIn: r(),
  }),
);
registerStaticMaker(["kind", "fields", "location"], (r) => ({
  kind: r(),
  fields: r(),
  location: r(),
}));
registerStaticMaker(["name", "value", "location"], (r) => ({
  name: r(),
  value: r(),
  location: r(),
}));
registerStaticMaker(["kind", "name", "location", "resolution"], (r) => ({
  kind: r(),
  name: r(),
  location: r(),
  resolution: r(),
}));
registerStaticMaker(["kind", "operator", "args", "argumentsRange", "location"], (r) => ({
  kind: r(),
  operator: r(),
  args: r(),
  argumentsRange: r(),
  location: r(),
}));
registerStaticMaker(["kind", "value", "location"], (r) => ({
  kind: r(),
  value: r(),
  location: r(),
}));
registerStaticMaker(["kind", "name", "location"], (r) => ({ kind: r(), name: r(), location: r() }));
registerStaticMaker(["kind", "value", "text", "location"], (r) => ({
  kind: r(),
  value: r(),
  text: r(),
  location: r(),
}));
registerStaticMaker(["kind", "elements", "location"], (r) => ({
  kind: r(),
  elements: r(),
  location: r(),
}));
registerStaticMaker(["kind", "operator", "spelling", "args", "location"], (r) => ({
  kind: r(),
  operator: r(),
  spelling: r(),
  args: r(),
  location: r(),
}));
registerStaticMaker(["kind", "condition", "consequent", "alternative", "location"], (r) => ({
  kind: r(),
  condition: r(),
  consequent: r(),
  alternative: r(),
  location: r(),
}));
registerStaticMaker(["kind", "operator", "args", "location"], (r) => ({
  kind: r(),
  operator: r(),
  args: r(),
  location: r(),
}));
registerStaticMaker(["kind", "record", "field", "location"], (r) => ({
  kind: r(),
  record: r(),
  field: r(),
  location: r(),
}));
registerStaticMaker(["kind", "operands", "prefixEnds", "location"], (r) => ({
  kind: r(),
  operands: r(),
  prefixEnds: r(),
  location: r(),
}));
registerStaticMaker(["line", "column"], (r) => ({ line: r(), column: r() }));
registerStaticMaker(["kind", "definitions", "body", "location"], (r) => ({
  kind: r(),
  definitions: r(),
  body: r(),
  location: r(),
}));
registerStaticMaker(["kind", "arms", "other", "otherRange", "location"], (r) => ({
  kind: r(),
  arms: r(),
  other: r(),
  otherRange: r(),
  location: r(),
}));
registerStaticMaker(["condition", "body", "range"], (r) => ({
  condition: r(),
  body: r(),
  range: r(),
}));
registerStaticMaker(["kind", "function", "args", "location"], (r) => ({
  kind: r(),
  function: r(),
  args: r(),
  location: r(),
}));
registerStaticMaker(["kind", "operands", "isBulleted", "location"], (r) => ({
  kind: r(),
  operands: r(),
  isBulleted: r(),
  location: r(),
}));
registerStaticMaker(["kind", "function", "updates", "location"], (r) => ({
  kind: r(),
  function: r(),
  updates: r(),
  location: r(),
}));
registerStaticMaker(["path", "value", "range"], (r) => ({ path: r(), value: r(), range: r() }));
registerStaticMaker(["kind", "name"], (r) => ({ kind: r(), name: r() }));
registerStaticMaker(
  ["kind", "operator", "args", "argumentsRange", "location", "resolution"],
  (r) => ({
    kind: r(),
    operator: r(),
    args: r(),
    argumentsRange: r(),
    location: r(),
    resolution: r(),
  }),
);
registerStaticMaker(["kind", "arms", "other", "location"], (r) => ({
  kind: r(),
  arms: r(),
  other: r(),
  location: r(),
}));
registerStaticMaker(["kind", "bounds", "body", "location"], (r) => ({
  kind: r(),
  bounds: r(),
  body: r(),
  location: r(),
}));
registerStaticMaker(["pattern", "set"], (r) => ({ pattern: r(), set: r() }));
registerStaticMaker(["kind", "name", "ranges"], (r) => ({ kind: r(), name: r(), ranges: r() }));
registerStaticMaker(["kind", "args", "tupleRange"], (r) => ({
  kind: r(),
  args: r(),
  tupleRange: r(),
}));
registerStaticMaker(["kind", "location"], (r) => ({ kind: r(), location: r() }));
registerStaticMaker(
  [
    "level",
    "isCorrect",
    "requiredLeibnizArgs",
    "params",
    "constraints",
    "argConstraints",
    "argParams",
    "allParams",
    "nonLeibnizParams",
    "appliedParams",
    "name",
    "formals",
    "maxLevels",
    "weights",
    "minMaxLevels",
    "conditions",
    "nonLeibniz",
  ],
  (r) => ({
    level: r(),
    isCorrect: r(),
    requiredLeibnizArgs: r(),
    params: r(),
    constraints: r(),
    argConstraints: r(),
    argParams: r(),
    allParams: r(),
    nonLeibnizParams: r(),
    appliedParams: r(),
    name: r(),
    formals: r(),
    maxLevels: r(),
    weights: r(),
    minMaxLevels: r(),
    conditions: r(),
    nonLeibniz: r(),
  }),
);
registerStaticMaker(
  [
    "level",
    "isCorrect",
    "params",
    "constraints",
    "argConstraints",
    "argParams",
    "allParams",
    "nonLeibnizParams",
    "appliedParams",
    "name",
    "formals",
    "nonLeibniz",
    "requiredLeibnizArgs",
    "maxLevels",
    "weights",
    "minMaxLevels",
    "conditions",
  ],
  (r) => ({
    level: r(),
    isCorrect: r(),
    params: r(),
    constraints: r(),
    argConstraints: r(),
    argParams: r(),
    allParams: r(),
    nonLeibnizParams: r(),
    appliedParams: r(),
    name: r(),
    formals: r(),
    nonLeibniz: r(),
    requiredLeibnizArgs: r(),
    maxLevels: r(),
    weights: r(),
    minMaxLevels: r(),
    conditions: r(),
  }),
);
registerStaticMaker(
  [
    "kind",
    "domain",
    "range",
    "hash",
    "fingerprint",
    "writtenKeys",
    "functionClass",
    "shape",
    "flags",
  ],
  (r) => ({
    kind: r(),
    domain: r(),
    range: r(),
    hash: r(),
    fingerprint: r(),
    writtenKeys: r(),
    functionClass: r(),
    shape: r(),
    flags: r(),
  }),
);
registerStaticMaker(["kind", "low", "high"], (r) => ({ kind: r(), low: r(), high: r() }));
registerStaticMaker(
  ["kind", "elements", "writtenElements", "hash", "fingerprint", "flags"],
  (r) => ({
    kind: r(),
    elements: r(),
    writtenElements: r(),
    hash: r(),
    fingerprint: r(),
    flags: r(),
  }),
);
registerStaticMaker(["kind", "expression", "bounds", "location"], (r) => ({
  kind: r(),
  expression: r(),
  bounds: r(),
  location: r(),
}));
registerStaticMaker(["kind", "pattern", "set", "body", "location"], (r) => ({
  kind: r(),
  pattern: r(),
  set: r(),
  body: r(),
  location: r(),
}));
registerStaticMaker(["kind", "params", "paramRanges", "body", "location"], (r) => ({
  kind: r(),
  params: r(),
  paramRanges: r(),
  body: r(),
  location: r(),
}));
registerStaticMaker(["kind", "bound", "predicate", "location"], (r) => ({
  kind: r(),
  bound: r(),
  predicate: r(),
  location: r(),
}));
registerStaticMaker(["kind", "name", "type", "rank", "hash", "fingerprint"], (r) => ({
  kind: r(),
  name: r(),
  type: r(),
  rank: r(),
  hash: r(),
  fingerprint: r(),
}));
registerStaticMaker(["kind"], (r) => ({ kind: r() }));
registerStaticMaker(["kind", "isDefinition"], (r) => ({ kind: r(), isDefinition: r() }));
registerStaticMaker(["operator", "index", "param"], (r) => ({
  operator: r(),
  index: r(),
  param: r(),
}));

export const decodeGraph = (
  encoded: EncodedGraph,
  reviver?: GraphReviver,
  options?: DecodeGraphOptions,
): unknown => {
  const [strings, shapes, numbers, segmentStarts = [], deferredShapes = [], lazyPoolStarts = []] =
    encoded.tables;
  const onDeferred = options?.onDeferred;
  const deferredObjects = options?.deferredObjects;
  const isDeferredShape = new Uint8Array(shapes.length);
  const isDeferredOpShape = new Uint8Array(shapes.length);
  for (const shape of deferredShapes) {
    isDeferredShape[shape] = 1;
    if (onDeferred !== undefined && shapes[shape].join("\0") === OPERATOR_DEF_SHAPE_KEY) {
      isDeferredOpShape[shape] = 1;
    }
  }
  const revivedKeys = reviver === undefined ? undefined : JSON.stringify(reviver.keys);
  const isRevivedShape = new Uint8Array(shapes.length);
  const hotShape = new Uint8Array(shapes.length);
  for (let shape = 0; shape < shapes.length; shape++) {
    if (isDeferredShape[shape] !== 0) continue;
    if (revivedKeys !== undefined && JSON.stringify(shapes[shape]) === revivedKeys) {
      isRevivedShape[shape] = 1;
      continue;
    }
    const keys = shapes[shape];
    if (keys.length === 2 || keys.length === 3) {
      const joined = keys.join("\0");
      if (joined === PARAM_SHAPE_KEY) hotShape[shape] = 1;
      else if (joined === DEF_UNIT_SHAPE_KEY) hotShape[shape] = 2;
      else if (joined === REC_UNIT_SHAPE_KEY) hotShape[shape] = 3;
    }
  }
  const segmentValues: unknown[] = [];
  segmentValues.length = segmentStarts.length;
  const isDecoded = new Uint8Array(segmentStarts.length);
  const lazyPoolValues: unknown[] = [];
  lazyPoolValues.length = lazyPoolStarts.length;
  const isLazyDecoded = new Uint8Array(lazyPoolStarts.length);
  const streamBytes = encoded.streamBytes;
  const isBinaryStream = encoded.isBinaryStream === true && streamBytes !== undefined;
  const digits = encoded.stream;
  const templates: (object | undefined)[] = [];
  templates.length = shapes.length;
  const makers: (((read: () => unknown) => object) | undefined)[] = [];
  makers.length = shapes.length;
  const sharedMakers: (((read: () => unknown, local: unknown[]) => object) | undefined)[] = [];
  sharedMakers.length = shapes.length;
  const getTemplate = (shape: number): object => {
    const known = templates[shape];
    if (known !== undefined) return known;
    const keys = shapes[shape];
    const cacheKey = JSON.stringify(keys);
    let template = cachedTemplates.get(cacheKey);
    if (template === undefined) {
      template = JSON.parse(
        `{${keys.map((key) => `${JSON.stringify(key)}:0`).join(",")}}`,
      ) as object;
      cachedTemplates.set(cacheKey, template);
    }
    templates[shape] = template;
    return template;
  };
  const getMaker = (shape: number): ((read: () => unknown) => object) => {
    const known = makers[shape];
    if (known !== undefined) return known;
    const keys = shapes[shape];
    const cacheKey = JSON.stringify(keys);
    let maker = cachedMakers.get(cacheKey);
    if (maker === undefined) {
      maker = new Function(
        "read",
        `return {${keys.map((key) => `${key === "__proto__" ? `["__proto__"]` : JSON.stringify(key)}: read()`).join(", ")}};`,
      ) as (read: () => unknown) => object;
      cachedMakers.set(cacheKey, maker);
    }
    makers[shape] = maker;
    return maker;
  };
  const getSharedMaker = (shape: number): ((read: () => unknown, local: unknown[]) => object) => {
    const known = sharedMakers[shape];
    if (known !== undefined) return known;
    const keys = shapes[shape];
    const cacheKey = JSON.stringify(keys);
    let maker = cachedSharedMakers.get(cacheKey);
    if (maker === undefined) {
      const init = keys
        .map((key) => `${key === "__proto__" ? `["__proto__"]` : JSON.stringify(key)}: undefined`)
        .join(", ");
      const assigns = keys.map((key) => `o[${JSON.stringify(key)}] = read();`).join(" ");
      maker = new Function(
        "read",
        "local",
        `const o = {${init}}; local.push(o); ${assigns} return o;`,
      ) as (read: () => unknown, local: unknown[]) => object;
      cachedSharedMakers.set(cacheKey, maker);
    }
    sharedMakers[shape] = maker;
    return maker;
  };
  let rawBytes: Uint8Array | undefined = encoded.rawBytes;
  const fromBase64: ((text: string) => Uint8Array) | undefined = Reflect.get(
    Uint8Array,
    "fromBase64",
  );
  const getRawBytes = (): Uint8Array => {
    if (rawBytes !== undefined) return rawBytes;
    const text = encoded.bytes ?? "";
    rawBytes =
      fromBase64?.call(Uint8Array, text) ??
      Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
    return rawBytes;
  };
  const shared: unknown[] = [];
  let local: unknown[] = shared;
  let position = 0;
  let lastPosTable: PositionTable | undefined;
  const checkPosTable = (value: unknown): PositionTable => {
    if (value === lastPosTable && lastPosTable !== undefined) return lastPosTable;
    if (!isPositionTable(value)) throw new TlaGraphError("A location has no position table");
    lastPosTable = value;
    return value;
  };
  const deferredByKey = new Map<string, DeferredKeyEntry>();
  const getDeferredKeyEntry = (key: string): DeferredKeyEntry => {
    let entry = deferredByKey.get(key);
    if (entry !== undefined) return entry;
    const segments = new WeakMap<object, number>();
    const values = new WeakMap<object, unknown>();
    const descriptor: PropertyDescriptor = {
      get(this: Record<string, unknown>) {
        if (values.has(this)) return values.get(this);
        const segment = segments.get(this);
        if (segment === undefined) return undefined;
        const value = decodeSegment(segment);
        values.set(this, value);
        if (onDeferred !== undefined) {
          Object.defineProperty(this, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          });
          onDeferred(this, key, value);
        }
        return value;
      },
      set(this: Record<string, unknown>, value: unknown) {
        values.set(this, value);
        Object.defineProperty(this, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
      enumerable: true,
      configurable: true,
    };
    entry = { descriptor, segments, values };
    deferredByKey.set(key, entry);
    return entry;
  };
  const defer = (object: Record<string, unknown>, key: string, segment: number) => {
    deferredObjects?.add(object);
    const entry = getDeferredKeyEntry(key);
    entry.segments.set(object, segment);
    Object.defineProperty(object, key, entry.descriptor);
  };
  let readRoot: () => unknown;
  const decodeSegment = (segment: number): unknown => {
    if (isDecoded[segment] === 0) {
      const outerPosition = position;
      const outerLocal = local;
      position = segmentStarts[segment];
      local = [];
      segmentValues[segment] = readRoot();
      isDecoded[segment] = 1;
      position = outerPosition;
      local = outerLocal;
    }
    return segmentValues[segment];
  };
  const decodeLazyPool = (index: number): unknown => {
    if (isLazyDecoded[index] === 0) {
      const outerPosition = position;
      const outerLocal = local;
      position = lazyPoolStarts[index];
      local = [];
      lazyPoolValues[index] = readRoot();
      isLazyDecoded[index] = 1;
      position = outerPosition;
      local = outerLocal;
    }
    return lazyPoolValues[index];
  };

  if (isBinaryStream) {
    const readVarintSlow = (firstByte: number, secondByte: number): number => {
      let value = (firstByte & 127) | ((secondByte & 127) << 7);
      for (let mult = 16384; ; mult *= 128) {
        const byte = streamBytes[position++];
        if (byte < 128) return value + byte * mult;
        value += (byte & 127) * mult;
      }
    };
    const nextBinary = (): number => {
      const firstByte = streamBytes[position++];
      if (firstByte < 128) return firstByte;
      const secondByte = streamBytes[position++];
      if (secondByte < 128) return (firstByte & 127) | (secondByte << 7);
      return readVarintSlow(firstByte, secondByte);
    };
    const readNumberBinary = (): number => {
      let tag = streamBytes[position++];
      if (tag >= 128) {
        const secondByte = streamBytes[position++];
        tag = secondByte < 128 ? (tag & 127) | (secondByte << 7) : readVarintSlow(tag, secondByte);
      }
      if (tag >= SMALL_START) return tag - SMALL_START;
      if (tag === NUMBER) return numbers[nextBinary()];
      throw new TlaGraphError(`Expected number tag, got ${tag}`);
    };
    const readStringArrayBinary = (isShared: boolean): string[] => {
      const length = nextBinary();
      const array: string[] = [];
      array.length = length;
      if (isShared) local.push(array);
      for (let index = 0; index < length; index++) {
        let stringId = streamBytes[position++];
        if (stringId >= 128) {
          const secondByte = streamBytes[position++];
          stringId =
            secondByte < 128
              ? (stringId & 127) | (secondByte << 7)
              : readVarintSlow(stringId, secondByte);
        }
        array[index] = strings[stringId];
      }
      return array;
    };
    const readStringIntMapBinary = (isShared: boolean): Map<string, number> => {
      const size = nextBinary();
      const map = new Map<string, number>();
      if (isShared) local.push(map);
      for (let index = 0; index < size; index++) {
        let stringId = streamBytes[position++];
        if (stringId >= 128) {
          const secondByte = streamBytes[position++];
          stringId =
            secondByte < 128
              ? (stringId & 127) | (secondByte << 7)
              : readVarintSlow(stringId, secondByte);
        }
        let intValue = streamBytes[position++];
        if (intValue >= 128) {
          const secondByte = streamBytes[position++];
          intValue =
            secondByte < 128
              ? (intValue & 127) | (secondByte << 7)
              : readVarintSlow(intValue, secondByte);
        }
        map.set(strings[stringId], intValue);
      }
      return map;
    };
    const readPosTableBinary = (): PositionTable => {
      if (streamBytes[position] === REFERENCE) {
        position++;
        const index = nextBinary();
        return checkPosTable(shared[index]);
      }
      return checkPosTable(readBinary());
    };
    const readStringFastBinary = (): string => {
      const nextTag = streamBytes[position];
      if (nextTag === STRING) {
        position++;
        return strings[nextBinary()];
      }
      if (nextTag === REFERENCE) {
        position++;
        return String(shared[nextBinary()]);
      }
      return String(readBinary());
    };
    const readLocBinary = (): TokenLocation => {
      let tag0 = streamBytes[position++];
      if (tag0 >= 128) {
        const b1 = streamBytes[position++];
        tag0 = b1 < 128 ? (tag0 & 127) | (b1 << 7) : readVarintSlow(tag0, b1);
      }
      const line = tag0 >= SMALL_START ? tag0 - SMALL_START : numbers[nextBinary()];
      let tag1 = streamBytes[position++];
      if (tag1 >= 128) {
        const b1 = streamBytes[position++];
        tag1 = b1 < 128 ? (tag1 & 127) | (b1 << 7) : readVarintSlow(tag1, b1);
      }
      const column = tag1 >= SMALL_START ? tag1 - SMALL_START : numbers[nextBinary()];
      let table: PositionTable;
      if (streamBytes[position] === REFERENCE) {
        position++;
        let refIdx = streamBytes[position++];
        if (refIdx >= 128) {
          const b1 = streamBytes[position++];
          refIdx = b1 < 128 ? (refIdx & 127) | (b1 << 7) : readVarintSlow(refIdx, b1);
        }
        const refVal = shared[refIdx];
        table =
          refVal === lastPosTable && lastPosTable !== undefined
            ? lastPosTable
            : checkPosTable(refVal);
      } else {
        table = checkPosTable(readBinary());
      }
      let tag2 = streamBytes[position++];
      if (tag2 >= 128) {
        const b1 = streamBytes[position++];
        tag2 = b1 < 128 ? (tag2 & 127) | (b1 << 7) : readVarintSlow(tag2, b1);
      }
      const startToken = (tag2 >= SMALL_START ? tag2 - SMALL_START : numbers[nextBinary()]) - 1;
      let tag3 = streamBytes[position++];
      if (tag3 >= 128) {
        const b1 = streamBytes[position++];
        tag3 = b1 < 128 ? (tag3 & 127) | (b1 << 7) : readVarintSlow(tag3, b1);
      }
      const endToken = (tag3 >= SMALL_START ? tag3 - SMALL_START : numbers[nextBinary()]) - 1;
      return new TokenLocation(line, column, table, startToken, endToken);
    };
    const readRangeBinary = (): TokenRange => {
      const module = readStringFastBinary();
      const table = readPosTableBinary();
      const startToken = readNumberBinary();
      return new TokenRange(module, table, startToken, readNumberBinary());
    };
    const readStrOrValBinary = (): unknown => {
      if (streamBytes[position] === STRING) {
        position++;
        return strings[nextBinary()];
      }
      return readBinary();
    };
    const readLocOrValBinary = (): unknown => {
      if (streamBytes[position] === LOCATION) {
        position++;
        return readLocBinary();
      }
      return readBinary();
    };
    const readRangeOrValBinary = (): unknown => {
      const t = streamBytes[position];
      if (t === RANGE) {
        position++;
        return readRangeBinary();
      }
      if (t === UNDEFINED) {
        position++;
        return undefined;
      }
      return readBinary();
    };
    const readBoolOrValBinary = (): unknown => {
      const t = streamBytes[position];
      if (t === FALSE) {
        position++;
        return false;
      }
      if (t === TRUE) {
        position++;
        return true;
      }
      return readBinary();
    };
    const readSharedBinary = (): unknown => {
      let tag = streamBytes[position++];
      if (tag >= 128) {
        const secondByte = streamBytes[position++];
        tag = secondByte < 128 ? (tag & 127) | (secondByte << 7) : readVarintSlow(tag, secondByte);
      }
      switch (tag) {
        case OBJECT: {
          let shape = streamBytes[position++];
          if (shape >= 128) {
            const secondByte = streamBytes[position++];
            shape =
              secondByte < 128
                ? (shape & 127) | (secondByte << 7)
                : readVarintSlow(shape, secondByte);
          }
          if (reviver !== undefined && isRevivedShape[shape] === 1) {
            const slot = local.length;
            local.push(undefined);
            const revived = reviver.revive(getMaker(shape)(readBinary));
            local[slot] = revived;
            return revived;
          }
          if (isDeferredShape[shape] === 0) {
            const maker = sharedMakers[shape] ?? getSharedMaker(shape);
            return maker(readBinary, local);
          }
          if (isDeferredOpShape[shape] === 1) {
            const slots = local;
            const slot = slots.length;
            slots.push(undefined);
            const kind = readStrOrValBinary();
            const name = readStrOrValBinary();
            const params = readBinary();
            const head = readRangeOrValBinary();
            let def: object;
            if (streamBytes[position] === DEFERRED) {
              position++;
              const segment = nextBinary();
              const bodyRange = readRangeOrValBinary();
              const isLocal = readBoolOrValBinary();
              const isRecursive = readBoolOrValBinary();
              const location = readLocOrValBinary();
              def = new DeferredOperatorDefinition(
                kind,
                name,
                params,
                head,
                segment,
                bodyRange,
                isLocal,
                isRecursive,
                location,
                decodeSegment,
                onDeferred,
              );
              deferredObjects?.add(def);
            } else {
              const body = readBinary();
              const bodyRange = readRangeOrValBinary();
              const isLocal = readBoolOrValBinary();
              const isRecursive = readBoolOrValBinary();
              const location = readLocOrValBinary();
              def = { kind, name, params, head, body, bodyRange, isLocal, isRecursive, location };
            }
            slots[slot] = def;
            return def;
          }
          const keys = shapes[shape];
          const object: Record<string, unknown> = { ...getTemplate(shape) };
          local.push(object);
          for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            if (streamBytes[position] === DEFERRED) {
              position++;
              defer(object, key, nextBinary());
            } else {
              object[key] = readBinary();
            }
          }
          return object;
        }
        case STRING_ARRAY:
          return readStringArrayBinary(true);
        case STRING_INT_MAP:
          return readStringIntMapBinary(true);
        case ARRAY: {
          let length = streamBytes[position++];
          if (length >= 128) {
            const secondByte = streamBytes[position++];
            length =
              secondByte < 128
                ? (length & 127) | (secondByte << 7)
                : readVarintSlow(length, secondByte);
          }
          const array: unknown[] = [];
          if (length > 0) array.length = length;
          local.push(array);
          for (let index = 0; index < length; index++) array[index] = readBinary();
          return array;
        }
        case LOCATION: {
          const slots = local;
          const slot = slots.length;
          slots.push(undefined);
          const location = readLocBinary();
          slots[slot] = location;
          return location;
        }
        case RANGE: {
          const slots = local;
          const slot = slots.length;
          slots.push(undefined);
          const range = readRangeBinary();
          slots[slot] = range;
          return range;
        }
        case MAP: {
          const size = nextBinary();
          const map = new Map<unknown, unknown>();
          local.push(map);
          for (let index = 0; index < size; index++) {
            const key = readBinary();
            map.set(key, readBinary());
          }
          return map;
        }
        case SET: {
          const size = nextBinary();
          const set = new Set<unknown>();
          local.push(set);
          for (let index = 0; index < size; index++) set.add(readBinary());
          return set;
        }
        case INT32_ARRAY:
        case UINT32_ARRAY:
        case UINT8_ARRAY: {
          const length = nextBinary();
          const array =
            tag === INT32_ARRAY
              ? new Int32Array(length)
              : tag === UINT32_ARRAY
                ? new Uint32Array(length)
                : new Uint8Array(length);
          local.push(array);
          for (let index = 0; index < length; index++) {
            const element = nextBinary();
            array[index] = element >= SMALL_START ? element - SMALL_START : numbers[nextBinary()];
          }
          return array;
        }
        case BYTES: {
          const arrayTag = nextBinary();
          const offset = nextBinary();
          const length = nextBinary();
          const view = getRawBytes();
          const byteOffset = view.byteOffset + offset;
          const array =
            arrayTag === INT32_ARRAY
              ? new Int32Array(view.buffer, byteOffset, length)
              : arrayTag === UINT32_ARRAY
                ? new Uint32Array(view.buffer, byteOffset, length)
                : new Uint8Array(view.buffer, byteOffset, length);
          local.push(array);
          return array;
        }
        default:
          throw new TlaGraphError(`A graph has no shared tag ${tag}`);
      }
    };
    const readBinary = (): unknown => {
      let tag = streamBytes[position++];
      if (tag < 128) {
        if (tag >= SMALL_START) return tag - SMALL_START;
      } else {
        const secondByte = streamBytes[position++];
        tag = secondByte < 128 ? (tag & 127) | (secondByte << 7) : readVarintSlow(tag, secondByte);
        if (tag >= SMALL_START) return tag - SMALL_START;
      }
      switch (tag) {
        case STRING: {
          let index = streamBytes[position++];
          if (index >= 128) {
            const secondByte = streamBytes[position++];
            index =
              secondByte < 128
                ? (index & 127) | (secondByte << 7)
                : readVarintSlow(index, secondByte);
          }
          return strings[index];
        }
        case REFERENCE: {
          let index = streamBytes[position++];
          if (index >= 128) {
            const secondByte = streamBytes[position++];
            index =
              secondByte < 128
                ? (index & 127) | (secondByte << 7)
                : readVarintSlow(index, secondByte);
          }
          return shared[index];
        }
        case LOCAL: {
          let index = streamBytes[position++];
          if (index >= 128) {
            const secondByte = streamBytes[position++];
            index =
              secondByte < 128
                ? (index & 127) | (secondByte << 7)
                : readVarintSlow(index, secondByte);
          }
          return local[index];
        }
        case LAZY_REF: {
          let index = streamBytes[position++];
          if (index >= 128) {
            const secondByte = streamBytes[position++];
            index =
              secondByte < 128
                ? (index & 127) | (secondByte << 7)
                : readVarintSlow(index, secondByte);
          }
          return decodeLazyPool(index);
        }
        case OBJECT: {
          let shape = streamBytes[position++];
          if (shape >= 128) {
            const secondByte = streamBytes[position++];
            shape =
              secondByte < 128
                ? (shape & 127) | (secondByte << 7)
                : readVarintSlow(shape, secondByte);
          }
          const hot = hotShape[shape];
          if (hot !== 0) {
            if (hot === 1) {
              const name = readStrOrValBinary();
              const b = streamBytes[position];
              let arity: unknown;
              if (b >= SMALL_START && b < 128) {
                position++;
                arity = b - SMALL_START;
              } else {
                arity = readBinary();
              }
              const location = readLocOrValBinary();
              return { name, arity, location };
            }
            if (hot === 2) {
              const kind = readStrOrValBinary();
              let definition: unknown;
              if (streamBytes[position] === REFERENCE) {
                position++;
                definition = shared[nextBinary()];
              } else {
                definition = readBinary();
              }
              return { kind, definition };
            }
            const kind = readStrOrValBinary();
            const declarations = readBinary();
            const location = readLocOrValBinary();
            return { kind, declarations, location };
          }
          if (isDeferredShape[shape] === 0) {
            const maker = makers[shape] ?? getMaker(shape);
            const object = maker(readBinary);
            return reviver !== undefined && isRevivedShape[shape] === 1
              ? reviver.revive(object)
              : object;
          }
          if (isDeferredOpShape[shape] === 1) {
            const kind = readBinary();
            const name = readBinary();
            const params = readBinary();
            const head = readBinary();
            if (streamBytes[position] === DEFERRED) {
              position++;
              const segment = nextBinary();
              const bodyRange = readBinary();
              const isLocal = readBinary();
              const isRecursive = readBinary();
              const location = readBinary();
              const def = new DeferredOperatorDefinition(
                kind,
                name,
                params,
                head,
                segment,
                bodyRange,
                isLocal,
                isRecursive,
                location,
                decodeSegment,
                onDeferred,
              );
              deferredObjects?.add(def);
              return def;
            }
            const body = readBinary();
            const bodyRange = readBinary();
            const isLocal = readBinary();
            const isRecursive = readBinary();
            const location = readBinary();
            return { kind, name, params, head, body, bodyRange, isLocal, isRecursive, location };
          }
          const keys = shapes[shape];
          const object: Record<string, unknown> = { ...getTemplate(shape) };
          for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            if (streamBytes[position] === DEFERRED) {
              position++;
              defer(object, key, nextBinary());
            } else {
              object[key] = readBinary();
            }
          }
          return object;
        }
        case STRING_ARRAY:
          return readStringArrayBinary(false);
        case STRING_INT_MAP:
          return readStringIntMapBinary(false);
        case ARRAY: {
          let length = streamBytes[position++];
          if (length >= 128) {
            const secondByte = streamBytes[position++];
            length =
              secondByte < 128
                ? (length & 127) | (secondByte << 7)
                : readVarintSlow(length, secondByte);
          }
          if (length === 0) return [];
          if (length === 1) return [readBinary()];
          if (length === 2) return [readBinary(), readBinary()];
          if (length === 3) return [readBinary(), readBinary(), readBinary()];
          const array: unknown[] = [];
          array.length = length;
          for (let index = 0; index < length; index++) array[index] = readBinary();
          return array;
        }
        case SHARED:
          return readSharedBinary();
        case LOCATION:
          return readLocBinary();
        case RANGE:
          return readRangeBinary();
        case UNDEFINED:
          return undefined;
        case NULL:
          return null;
        case FALSE:
          return false;
        case TRUE:
          return true;
        case NUMBER:
          return numbers[nextBinary()];
        case BIGINT:
          return BigInt(strings[nextBinary()]);
        case DEFERRED:
          return new LazyCell(decodeSegment, nextBinary());
        case MAP: {
          const size = nextBinary();
          const map = new Map<unknown, unknown>();
          for (let index = 0; index < size; index++) {
            const key = readBinary();
            map.set(key, readBinary());
          }
          return map;
        }
        case SET: {
          const size = nextBinary();
          const set = new Set<unknown>();
          for (let index = 0; index < size; index++) set.add(readBinary());
          return set;
        }
        case INT32_ARRAY:
        case UINT32_ARRAY:
        case UINT8_ARRAY: {
          const length = nextBinary();
          const array =
            tag === INT32_ARRAY
              ? new Int32Array(length)
              : tag === UINT32_ARRAY
                ? new Uint32Array(length)
                : new Uint8Array(length);
          for (let index = 0; index < length; index++) {
            const element = nextBinary();
            array[index] = element >= SMALL_START ? element - SMALL_START : numbers[nextBinary()];
          }
          return array;
        }
        case BYTES: {
          const arrayTag = nextBinary();
          const offset = nextBinary();
          const length = nextBinary();
          const view = getRawBytes();
          const byteOffset = view.byteOffset + offset;
          return arrayTag === INT32_ARRAY
            ? new Int32Array(view.buffer, byteOffset, length)
            : arrayTag === UINT32_ARRAY
              ? new Uint32Array(view.buffer, byteOffset, length)
              : new Uint8Array(view.buffer, byteOffset, length);
        }
        default:
          throw new TlaGraphError(`A graph has no tag ${tag}`);
      }
    };
    readRoot = readBinary;
    const poolSize = nextBinary();
    for (let index = 0; index < poolSize; index++) readBinary();
    return readBinary();
  }

  const next =
    streamBytes !== undefined
      ? () => {
          let digit = DIGIT_VALUES[streamBytes[position++]];
          if (digit < 32) return digit;
          let value = digit & 31;
          digit = DIGIT_VALUES[streamBytes[position++]];
          value |= (digit & 31) << 5;
          if (digit < 32) return value;
          for (let scale = 1024; ; scale *= 32) {
            digit = DIGIT_VALUES[streamBytes[position++]];
            value += (digit & 31) * scale;
            if (digit < 32) return value;
          }
        }
      : () => {
          let digit = DIGIT_VALUES[digits.charCodeAt(position++)];
          if (digit < 32) return digit;
          let value = digit & 31;
          digit = DIGIT_VALUES[digits.charCodeAt(position++)];
          value |= (digit & 31) << 5;
          if (digit < 32) return value;
          for (let scale = 1024; ; scale *= 32) {
            digit = DIGIT_VALUES[digits.charCodeAt(position++)];
            value += (digit & 31) * scale;
            if (digit < 32) return value;
          }
        };
  const readNumber = (): number => {
    const saved = position;
    const tag = next();
    if (tag >= SMALL_START) return tag - SMALL_START;
    if (tag === NUMBER) return numbers[next()];
    position = saved;
    return Number(readValue(false));
  };
  const read = (): unknown => readValue(false);
  const readValue = (isShared: boolean): unknown => {
    const tag = next();
    if (tag >= SMALL_START) return tag - SMALL_START;
    switch (tag) {
      case UNDEFINED:
        return undefined;
      case NULL:
        return null;
      case FALSE:
        return false;
      case TRUE:
        return true;
      case NUMBER:
        return numbers[next()];
      case STRING:
        return strings[next()];
      case BIGINT:
        return BigInt(strings[next()]);
      case REFERENCE:
        return shared[next()];
      case LOCAL:
        return local[next()];
      case LAZY_REF:
        return decodeLazyPool(next());
      case DEFERRED:
        return new LazyCell(decodeSegment, next());
      case SHARED:
        return readValue(true);
      case STRING_ARRAY: {
        const length = next();
        const array: string[] = [];
        array.length = length;
        if (isShared) local.push(array);
        for (let index = 0; index < length; index++) array[index] = strings[next()];
        return array;
      }
      case STRING_INT_MAP: {
        const size = next();
        const map = new Map<string, number>();
        if (isShared) local.push(map);
        for (let index = 0; index < size; index++) map.set(strings[next()], next());
        return map;
      }
      case ARRAY: {
        const length = next();
        if (!isShared) {
          if (length === 0) return [];
          if (length === 1) return [readValue(false)];
          if (length === 2) return [readValue(false), readValue(false)];
          if (length === 3) return [readValue(false), readValue(false), readValue(false)];
        }
        const array: unknown[] = [];
        if (length > 0) array.length = length;
        if (isShared) local.push(array);
        for (let index = 0; index < length; index++) array[index] = readValue(false);
        return array;
      }
      case MAP: {
        const size = next();
        const map = new Map<unknown, unknown>();
        if (isShared) local.push(map);
        for (let index = 0; index < size; index++) {
          const key = readValue(false);
          map.set(key, readValue(false));
        }
        return map;
      }
      case SET: {
        const size = next();
        const set = new Set<unknown>();
        if (isShared) local.push(set);
        for (let index = 0; index < size; index++) set.add(readValue(false));
        return set;
      }
      case INT32_ARRAY:
      case UINT32_ARRAY:
      case UINT8_ARRAY: {
        const length = next();
        const array =
          tag === INT32_ARRAY
            ? new Int32Array(length)
            : tag === UINT32_ARRAY
              ? new Uint32Array(length)
              : new Uint8Array(length);
        if (isShared) local.push(array);
        for (let index = 0; index < length; index++) {
          const element = next();
          array[index] = element >= SMALL_START ? element - SMALL_START : numbers[next()];
        }
        return array;
      }
      case BYTES: {
        const arrayTag = next();
        const offset = next();
        const length = next();
        const view = getRawBytes();
        const byteOffset = view.byteOffset + offset;
        const array =
          arrayTag === INT32_ARRAY
            ? new Int32Array(view.buffer, byteOffset, length)
            : arrayTag === UINT32_ARRAY
              ? new Uint32Array(view.buffer, byteOffset, length)
              : new Uint8Array(view.buffer, byteOffset, length);
        if (isShared) local.push(array);
        return array;
      }
      case LOCATION: {
        const slots = local;
        const slot = slots.length;
        if (isShared) slots.push(undefined);
        const line = readNumber();
        const column = readNumber();
        const table = checkPosTable(readValue(false));
        const location = new TokenLocation(line, column, table);
        const startToken = readNumber() - 1;
        location.setRange(startToken, readNumber() - 1);
        if (isShared) slots[slot] = location;
        return location;
      }
      case RANGE: {
        const slots = local;
        const slot = slots.length;
        if (isShared) slots.push(undefined);
        const module = String(readValue(false));
        const table = checkPosTable(readValue(false));
        const startToken = readNumber();
        const range = new TokenRange(module, table, startToken, readNumber());
        if (isShared) slots[slot] = range;
        return range;
      }
      case OBJECT: {
        const shape = next();
        if (reviver !== undefined && isRevivedShape[shape] === 1) {
          const slot = local.length;
          if (isShared) local.push(undefined);
          const revived = reviver.revive(getMaker(shape)(read));
          if (isShared) local[slot] = revived;
          return revived;
        }
        if (isDeferredShape[shape] === 0) {
          return isShared ? getSharedMaker(shape)(read, local) : getMaker(shape)(read);
        }
        if (isDeferredOpShape[shape] === 1) {
          const slots = local;
          const slot = slots.length;
          if (isShared) slots.push(undefined);
          const kind = readValue(false);
          const name = readValue(false);
          const params = readValue(false);
          const head = readValue(false);
          const bodyVal = readValue(false);
          const bodyRange = readValue(false);
          const isLocal = readValue(false);
          const isRecursive = readValue(false);
          const location = readValue(false);
          const def =
            bodyVal instanceof LazyCell
              ? new DeferredOperatorDefinition(
                  kind,
                  name,
                  params,
                  head,
                  bodyVal.segment,
                  bodyRange,
                  isLocal,
                  isRecursive,
                  location,
                  decodeSegment,
                  onDeferred,
                )
              : {
                  kind,
                  name,
                  params,
                  head,
                  body: bodyVal,
                  bodyRange,
                  isLocal,
                  isRecursive,
                  location,
                };
          if (bodyVal instanceof LazyCell) deferredObjects?.add(def);
          if (isShared) slots[slot] = def;
          return def;
        }
        const keys = shapes[shape];
        const object: Record<string, unknown> = { ...getTemplate(shape) };
        if (isShared) local.push(object);
        for (let index = 0; index < keys.length; index++) {
          const key = keys[index];
          const value = readValue(false);
          if (value instanceof LazyCell) defer(object, key, value.segment);
          else object[key] = value;
        }
        return object;
      }
      default:
        throw new TlaGraphError(`A graph has no tag ${tag}`);
    }
  };
  readRoot = read;
  const poolSize = next();
  for (let index = 0; index < poolSize; index++) read();
  return read();
};
