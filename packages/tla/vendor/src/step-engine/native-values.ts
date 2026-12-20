import { TlaStepEngineFallback } from "../errors";
import {
  applyFunction,
  createTuple,
  decodeCodeUnits,
  isModelValue,
  stringToUnits,
  TextUnits,
  type FunctionValue,
  type Value,
} from "../values";
import { registers } from "./engine";
import { FIELDS, getField, getFieldOf, getList, getNumber } from "./heap";

export const EMPTY: unique symbol = Symbol("Empty");
export const ABSENT: unique symbol = Symbol("Absent");
export const UNRESOLVABLE: unique symbol = Symbol("Unresolvable");

export class NObj {
  readonly id: number;
  tla: Value | undefined;

  constructor(id: number) {
    this.id = id;
    this.tla = undefined;
  }
}

export class NSym {
  readonly id: number;
  readonly tla: Value;

  constructor(id: number, tla: Value) {
    this.id = id;
    this.tla = tla;
  }
}

export class Raw {
  readonly value: Value;

  constructor(value: Value) {
    this.value = value;
  }
}

export class NEnvBase {
  readonly env: number;

  constructor(environment: number) {
    this.env = environment;
  }
}

export class NLocalBase {
  readonly slot: number;
  readonly constant: boolean;

  constructor(slot: number, isConstant: boolean) {
    this.slot = slot;
    this.constant = isConstant;
  }
}

type NBase = NEnvBase | NLocalBase | typeof UNRESOLVABLE | NativeValue;

export class NRef {
  readonly base: NBase;
  readonly name: NativeValue;
  readonly strict: boolean;
  readonly this: NativeValue;

  constructor(base: NBase, name: NativeValue, isStrict: boolean, thisValue: NativeValue) {
    this.base = base;
    this.name = name;
    this.strict = isStrict;
    this.this = thisValue;
  }
}

export class NCtx {
  readonly lex: number;
  readonly var: number;
  readonly priv: Value;
  readonly func: NativeValue;
  readonly gen: NativeValue;

  constructor(lex: number, varEnv: number, priv: Value, func: NativeValue, gen: NativeValue) {
    this.lex = lex;
    this.var = varEnv;
    this.priv = priv;
    this.func = func;
    this.gen = gen;
  }
}

export class NCallee {
  readonly func: NativeValue;
  readonly this: NativeValue;

  constructor(func: NativeValue, thisValue: NativeValue) {
    this.func = func;
    this.this = thisValue;
  }
}

export class NDesc {
  readonly value: NativeValue;
  readonly writable: NativeValue;
  readonly get: NativeValue;
  readonly set: NativeValue;
  readonly enumerable: NativeValue;
  readonly configurable: NativeValue;
  tla: Value | undefined;

  constructor(
    value: NativeValue,
    writable: NativeValue,
    get: NativeValue,
    set: NativeValue,
    enumerable: NativeValue,
    configurable: NativeValue,
  ) {
    this.value = value;
    this.writable = writable;
    this.get = get;
    this.set = set;
    this.enumerable = enumerable;
    this.configurable = configurable;
    this.tla = undefined;
  }
}

export class NCompletion {
  readonly type: string;
  value: NativeValue;
  target: Value;
  ctx: NativeValue;

  constructor(type: string, value: NativeValue, target: Value, context: NativeValue = undefined) {
    this.type = type;
    this.value = value;
    this.target = target;
    this.ctx = context;
  }
}

export class NRecord {
  readonly fields: Record<string, NativeValue>;

  constructor(fields: Record<string, NativeValue>) {
    this.fields = fields;
  }
}

export class NSavedFrame {
  readonly frame: NativeValue[] | undefined;
  readonly frameTla: Value | undefined;

  constructor(frame: NativeValue[] | undefined, frameTla: Value | undefined) {
    this.frame = frame;
    this.frameTla = frameTla;
  }
}

export type NativeValue =
  | undefined
  | null
  | boolean
  | number
  | string
  | NObj
  | NSym
  | Raw
  | NRef
  | NCtx
  | NCallee
  | NEnvBase
  | NLocalBase
  | NDesc
  | typeof EMPTY
  | typeof ABSENT
  | typeof UNRESOLVABLE
  | NativeValue[]
  | Value;

export const isData = (descriptor: NDesc) =>
  descriptor.value !== ABSENT || descriptor.writable !== ABSENT;

export const dataDesc = (
  value: NativeValue,
  isWritable: boolean,
  isEnumerable: boolean,
  isConfigurable: boolean,
) => new NDesc(value, isWritable, ABSENT, ABSENT, isEnumerable, isConfigurable);

const INT_LIMIT = 1073741824;
const view = new DataView(new ArrayBuffer(8));

export const hasNoLimbs = (number: number) =>
  !Number.isFinite(number) ||
  Object.is(number, -0) ||
  (Number.isInteger(number) && Math.abs(number) < INT_LIMIT);

const RAW_TRUE = new Raw(true);
const RAW_FALSE = new Raw(false);
const RAW_SMALL_INTS: Raw[] = Array.from({ length: 256 }, (_unused, index) => new Raw(index));

export const numberToTla = (number: number): Value => {
  const constants = registers.constants;
  if (
    (number | 0) === number &&
    number >= -1 &&
    number <= 256 &&
    (number !== 0 || 1 / number > 0)
  ) {
    const idx = number + 1;
    let cached = constants.smallNumbers[idx];
    if (cached === undefined) {
      cached = constants.makeTyped([
        "number",
        constants.makeNumber(["int", number < 0, number, constants.emptyTuple, 0]),
      ]);
      constants.smallNumbers[idx] = cached;
    }
    return cached;
  }
  const emptyTuple = constants.emptyTuple;
  const makeNumber = constants.makeNumber;
  const makeTyped = constants.makeTyped;
  if (
    (number | 0) === number &&
    number > -INT_LIMIT &&
    number < INT_LIMIT &&
    (number !== 0 || 1 / number > 0)
  ) {
    return makeTyped(["number", makeNumber(["int", number < 0, number, emptyTuple, 0])]);
  }
  if (Object.is(number, -0)) {
    return makeTyped(["number", makeNumber(["nzero", true, 0, emptyTuple, 0])]);
  }
  if (Number.isNaN(number)) {
    return makeTyped(["number", makeNumber(["nan", false, 0, emptyTuple, 0])]);
  }
  if (!Number.isFinite(number)) {
    return makeTyped(["number", makeNumber(["inf", number < 0, 0, emptyTuple, 0])]);
  }
  view.setFloat64(0, number);
  const high = view.getUint32(0);
  const exponentBits = (high >>> 20) & 0x7ff;
  const fraction = (high & 0xfffff) * 4294967296 + view.getUint32(4);
  let mantissa = exponentBits === 0 ? fraction : fraction + 4503599627370496;
  let exponent = exponentBits === 0 ? -1074 : exponentBits - 1075;
  while (mantissa % 2 === 0) {
    mantissa /= 2;
    exponent++;
  }
  let limbCount = 0;
  for (let rest = mantissa; rest > 0; rest = Math.floor(rest / 32768)) limbCount++;
  const limbs: Value[] = Array.from({ length: limbCount });
  for (let index = 0; index < limbCount; index++) {
    limbs[index] = mantissa % 32768;
    mantissa = Math.floor(mantissa / 32768);
  }
  return makeTyped(["number", makeNumber(["fin", number < 0, 0, createTuple(limbs), exponent])]);
};

export const numberFromTla = (record: Value): number => {
  const constants = registers.constants;
  if (
    typeof record === "object" &&
    record.kind === "Function" &&
    record.shape === constants.makeNumber.shape
  ) {
    const range = record.range;
    const kind = range[constants.numberSlotK];
    if (kind === "int") {
      const integer = range[constants.numberSlotI];
      if (typeof integer === "number") return integer;
      return getNumber(integer);
    }
    if (kind === "nzero") return -0;
    if (kind === "nan") return Number.NaN;
    const isNegative = range[constants.numberSlotNeg] === true;
    if (kind === "inf") return isNegative ? -Infinity : Infinity;
    const limbs = getList(range[constants.numberSlotM]);
    let mantissa = 0;
    for (let index = limbs.length - 1; index >= 0; index--) {
      mantissa = mantissa * 32768 + getNumber(limbs[index]);
    }
    const magnitude = mantissa * 2 ** getNumber(range[constants.numberSlotE]);
    return isNegative ? -magnitude : magnitude;
  }
  const kind = getField(record, FIELDS.k);
  if (kind === "int") return getNumber(getField(record, FIELDS.i));
  if (kind === "nzero") return -0;
  if (kind === "nan") return Number.NaN;
  const isNegative = getField(record, FIELDS.neg) === true;
  if (kind === "inf") return isNegative ? -Infinity : Infinity;
  const limbs = getList(getFieldOf(record, FIELDS.m));
  let mantissa = 0;
  for (let index = limbs.length - 1; index >= 0; index--) {
    mantissa = mantissa * 32768 + getNumber(limbs[index]);
  }
  const magnitude = mantissa * 2 ** getNumber(getField(record, FIELDS.e));
  return isNegative ? -magnitude : magnitude;
};

const assertCodeUnits: (elements: Value[]) => asserts elements is number[] = (elements) => {
  for (let index = 0; index < elements.length; index++) getNumber(elements[index]);
};

export const unitsToString = (units: Value): string => {
  if (units instanceof TextUnits) return units.text;
  const elements = getList(units);
  assertCodeUnits(elements);
  return decodeCodeUnits(elements);
};

export const unitsToNames = (list: Value): string[] => getList(list).map(unitsToString);

export const namesToUnits = (names: string[]): FunctionValue =>
  createTuple(names.map(stringToUnits));

export const keyToTla = (key: NKey): Value => {
  if (typeof key !== "string") return key.tla;
  const keys = registers.constants.keys;
  const found = keys.get(key);
  if (found !== undefined) return found;
  const made = toTla(key);
  keys.set(key, made);
  return made;
};

export const keyFromTla = (value: Value): NKey => {
  const key = getPropertyKey(fromTla(value));
  if (typeof key === "string" && !registers.constants.keys.has(key)) {
    registers.constants.keys.set(key, value);
  }
  return key;
};

export const toTla = (value: NativeValue): Value => {
  const constants = registers.constants;
  switch (typeof value) {
    case "undefined":
      return constants.undefinedValue;
    case "boolean":
      return value ? constants.trueValue : constants.falseValue;
    case "number":
      return numberToTla(value);
    case "string": {
      const keys = constants.keys;
      const cached = keys.get(value);
      if (cached !== undefined) return cached;
      const made = constants.makeTyped(["string", stringToUnits(value)]);
      if (value.length <= 16 && keys.size < 4096) keys.set(value, made);
      return made;
    }
    case "symbol":
      return value === EMPTY
        ? constants.empty
        : value === ABSENT
          ? constants.absent
          : constants.makeType(["unresolvable"]);
    default:
  }
  if (value === null) return constants.nullValue;
  if (value instanceof NObj) return value.tla ?? registers.nativeHeap.makeRefTla(value);
  if (value instanceof NSym) return value.tla;
  if (value instanceof Raw) return value.value;
  if (value instanceof NRef) {
    return constants.makeReference([
      "reference",
      toTla(value.base),
      toTla(value.name),
      value.strict,
      toTla(value.this),
    ]);
  }
  if (value instanceof NEnvBase) return constants.makeEnvironmentBase(["env", value.env]);
  if (value instanceof NLocalBase) {
    return constants.makeLocalBase(["local", value.slot, value.constant]);
  }
  if (value instanceof NCtx) {
    return constants.makeContext([
      value.lex,
      value.var,
      value.priv,
      toTla(value.func),
      toTla(value.gen),
    ]);
  }
  if (value instanceof NCallee) return constants.makeCallee([toTla(value.func), toTla(value.this)]);
  if (value instanceof NDesc) {
    value.tla ??= constants.makeDescriptor([
      toTla(value.value),
      toTla(value.writable),
      toTla(value.get),
      toTla(value.set),
      toTla(value.enumerable),
      toTla(value.configurable),
    ]);
    return value.tla;
  }
  if (Array.isArray(value)) return createTuple(value.map(toTla));
  return value;
};

export const isEmptyModel = (value: Value) =>
  isModelValue(value) && value.name === registers.constants.empty.name;

export const fromTla = (value: Value): NativeValue => {
  if (typeof value !== "object") {
    if (typeof value === "boolean") return value ? RAW_TRUE : RAW_FALSE;
    if (typeof value === "number" && (value | 0) === value && value >= 0 && value < 256) {
      return RAW_SMALL_INTS[value];
    }
    return new Raw(value);
  }
  const constants = registers.constants;
  if (value === constants.undefinedValue) return undefined;
  if (value === constants.nullValue) return null;
  if (value === constants.trueValue) return true;
  if (value === constants.falseValue) return false;
  if (value.kind !== "Function") {
    if (value === constants.absent) return ABSENT;
    if (value === constants.empty) return EMPTY;
    if (value.kind === "ModelValue") {
      if (value.name === constants.empty.name) return EMPTY;
      if (value.name === constants.absent.name) return ABSENT;
    }
    return value;
  }
  const shape = value.shape;
  if (shape > 0) {
    if (shape === constants.makeObjectRef.shape) {
      const range = value.range;
      const refKind = range[constants.refSlotType];
      if (refKind === "object") {
        const id = range[constants.refSlotId];
        return registers.nativeHeap.getRef(typeof id === "number" ? id : getNumber(id));
      }
      if (refKind === "symbol") {
        const id = range[constants.refSlotId];
        return registers.nativeHeap.getSymbol(typeof id === "number" ? id : getNumber(id));
      }
      return value;
    }
    if (shape === constants.makeTyped.shape) {
      const range = value.range;
      const typedKind = range[constants.typedSlotType];
      if (typedKind === "string") {
        const units = range[constants.typedSlotValue];
        return units instanceof TextUnits ? units.text : unitsToString(units);
      }
      if (typedKind === "number") {
        const numRec = range[constants.typedSlotValue];
        if (
          typeof numRec === "object" &&
          numRec.kind === "Function" &&
          numRec.shape === constants.makeNumber.shape
        ) {
          const numRange = numRec.range;
          if (numRange[constants.numberSlotK] === "int") {
            const integer = numRange[constants.numberSlotI];
            if (typeof integer === "number") return integer;
          }
        }
        return numberFromTla(numRec);
      }
      if (typedKind === "boolean") return range[constants.typedSlotValue] === true;
      if (typedKind === "undefined") return undefined;
      if (typedKind === "null") return null;
      return value;
    }
    if (shape === constants.makeType.shape) {
      if (value === constants.undefinedValue) return undefined;
      if (value === constants.nullValue) return null;
      const type = value.range[0];
      if (type === "undefined") return undefined;
      if (type === "null") return null;
      if (type === "unresolvable") return UNRESOLVABLE;
      return value;
    }
    if (shape === constants.makeContext.shape) {
      const range = value.range;
      const lex = range[constants.contextSlotLex];
      const varEnv = range[constants.contextSlotVar];
      return new NCtx(
        typeof lex === "number" ? lex : getNumber(lex),
        typeof varEnv === "number" ? varEnv : getNumber(varEnv),
        range[constants.contextSlotPriv],
        fromTla(range[constants.contextSlotFn]),
        fromTla(range[constants.contextSlotGen]),
      );
    }
  } else if (value.functionClass === "tuple") {
    return value;
  }
  const type = getField(value, FIELDS.type);
  if (type === undefined) {
    if (value.domain.length === 5 && getField(value, FIELDS.lex) !== undefined) {
      return new NCtx(
        getNumber(getField(value, FIELDS.lex)),
        getNumber(getField(value, FIELDS.var)),
        getFieldOf(value, FIELDS.priv),
        fromTla(getFieldOf(value, FIELDS.fn)),
        fromTla(getFieldOf(value, FIELDS.gen)),
      );
    }
    if (value.domain.length === 2 && getField(value, FIELDS.f) !== undefined) {
      return new NCallee(
        fromTla(getFieldOf(value, FIELDS.f)),
        fromTla(getFieldOf(value, FIELDS.this)),
      );
    }
    return value;
  }
  const heap = registers.nativeHeap;
  switch (type) {
    case "undefined":
      return undefined;
    case "null":
      return null;
    case "boolean":
      return value.domain.length === 2 ? getField(value, FIELDS.value) === true : value;
    case "number":
      return value.domain.length === 2 ? numberFromTla(getFieldOf(value, FIELDS.value)) : value;
    case "string":
      return value.domain.length === 2 ? unitsToString(getFieldOf(value, FIELDS.value)) : value;
    case "object":
      return heap.getRef(getNumber(getField(value, FIELDS.id)));
    case "symbol":
      return heap.getSymbol(getNumber(getField(value, FIELDS.id)));
    case "reference":
      return new NRef(
        fromTla(getFieldOf(value, FIELDS.base)),
        fromTla(getFieldOf(value, FIELDS.name)),
        getField(value, FIELDS.strict) === true,
        fromTla(getFieldOf(value, FIELDS.this)),
      );
    case "env":
      return new NEnvBase(getNumber(getField(value, FIELDS.env)));
    case "local":
      return new NLocalBase(
        getNumber(getField(value, FIELDS.slot)),
        getField(value, FIELDS.constant) === true,
      );
    case "unresolvable":
      return UNRESOLVABLE;
    default:
      return value;
  }
};

export const descriptorFromTla = (record: Value): NDesc => {
  const constants = registers.constants;
  let descriptor: NDesc;
  if (
    typeof record === "object" &&
    record.kind === "Function" &&
    record.shape === constants.makeDescriptor.shape
  ) {
    const range = record.range;
    const rawVal = range[constants.descriptorSlotValue];
    const rawWritable = range[constants.descriptorSlotWritable];
    const rawGet = range[constants.descriptorSlotGet];
    const rawSet = range[constants.descriptorSlotSet];
    const rawEnumerable = range[constants.descriptorSlotEnumerable];
    const rawConfigurable = range[constants.descriptorSlotConfigurable];
    const absent = constants.absent;
    const trueVal = constants.trueValue;
    const falseVal = constants.falseValue;
    descriptor = new NDesc(
      rawVal === absent ? ABSENT : fromTla(rawVal),
      rawWritable === trueVal
        ? true
        : rawWritable === falseVal
          ? false
          : rawWritable === absent
            ? ABSENT
            : fromTla(rawWritable),
      rawGet === absent ? ABSENT : fromTla(rawGet),
      rawSet === absent ? ABSENT : fromTla(rawSet),
      rawEnumerable === trueVal
        ? true
        : rawEnumerable === falseVal
          ? false
          : rawEnumerable === absent
            ? ABSENT
            : fromTla(rawEnumerable),
      rawConfigurable === trueVal
        ? true
        : rawConfigurable === falseVal
          ? false
          : rawConfigurable === absent
            ? ABSENT
            : fromTla(rawConfigurable),
    );
  } else if (typeof record === "object" && record.kind === "LazyFunction") {
    descriptor = new NDesc(
      fromTla(applyFunction(record, "value")),
      fromTla(applyFunction(record, "writable")),
      fromTla(applyFunction(record, "get")),
      fromTla(applyFunction(record, "set")),
      fromTla(applyFunction(record, "enumerable")),
      fromTla(applyFunction(record, "configurable")),
    );
  } else {
    descriptor = new NDesc(
      fromTla(getFieldOf(record, FIELDS.value)),
      fromTla(getFieldOf(record, FIELDS.writable)),
      fromTla(getFieldOf(record, FIELDS.get)),
      fromTla(getFieldOf(record, FIELDS.set)),
      fromTla(getFieldOf(record, FIELDS.enumerable)),
      fromTla(getFieldOf(record, FIELDS.configurable)),
    );
  }
  descriptor.tla = record;
  return descriptor;
};

export const toRaw = (value: NativeValue): Value =>
  typeof value === "object" && value !== null && value instanceof Raw ? value.value : toTla(value);

export const toList = (value: NativeValue): NativeValue[] => {
  if (Array.isArray(value)) return value;
  if (typeof value === "object" && value !== null && "kind" in value) {
    return getList(value).map(fromTla);
  }
  throw new TlaStepEngineFallback("a list that isn't a tuple");
};

export const getType = (value: NativeValue): string | undefined => {
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "string":
      return "string";
    default:
  }
  if (value === null) return "null";
  if (value instanceof NObj) return "object";
  if (value instanceof NSym) return "symbol";
  if (value instanceof NRef) return "reference";
  if (typeof value === "object" && "kind" in value && value.kind === "Function") {
    const type = getField(value, FIELDS.type);
    return typeof type === "string" ? type : undefined;
  }
  return undefined;
};

export const isPlain = (value: NativeValue) =>
  typeof value !== "object" || value === null || value instanceof NObj || value instanceof NSym;

export const getBucket = (key: string) => {
  const length = key.length;
  if (length === 0 || length > 10) return -1;
  for (let index = 0; index < length; index++) {
    const unit = key.charCodeAt(index);
    if (unit < 48 || unit > 57) return -1;
  }
  if (length > 1 && key.charCodeAt(0) === 48) return -1;
  if (length === 10 && key > "4294967294") return -1;
  return length <= 2 ? 0 : Number(key.slice(0, -2));
};

export type NKey = string | NSym;

const getPropertyKey = (value: NativeValue): NKey => {
  if (typeof value !== "string" && !(value instanceof NSym)) {
    throw new TlaStepEngineFallback("a property key that isn't one");
  }
  return value;
};
