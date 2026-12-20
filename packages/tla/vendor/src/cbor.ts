import {
  createModuleArgumentError,
  defineOperator,
  getJavaClassName,
  getKindString,
  getValue,
  overrideWithJava,
} from "./builtins";
import { TlaEvaluationError, TlaFileError, TlaModuleError } from "./errors";
import type { Builtin } from "./evaluate";
import { getNioException, makeParentDirectory, type FileSystem } from "./json";
import { prettyPrint } from "./pretty-print";
import {
  compareValues,
  createSortedFunction,
  createSortedRecord,
  createSortedSet,
  createTuple,
  formatValue,
  getFunctionClass,
  getModelValues,
  getSequenceElements,
  isFiniteSet,
  isTlcEnumerable,
  rankString,
  toFiniteFunction,
  toFiniteSet,
  type FunctionValue,
  type ModelValue,
  type Value,
} from "./values";

const UNSIGNED = 0;
const NEGATIVE = 1;
const BYTES = 2;
const TEXT = 3;
const ARRAY = 4;
const MAP = 5;
const TAG = 6;
const SIMPLE = 7;

const TAG_MODEL_VALUE = 39;
const TAG_SET = 258;
const TAG_FUNCTION = 33000;

const MAXIMUM_INTEGER = 2147483647n;

const formatForError = (value: Value) => prettyPrint(formatValue(value));

const getFunctionValue = (functionValue: FunctionValue): FunctionValue => {
  const elements = getSequenceElements(functionValue);
  if (elements !== undefined) return createTuple(elements);
  for (const key of functionValue.domain) {
    if (typeof key !== "string") return functionValue;
  }
  return createSortedRecord(functionValue.domain, functionValue.range);
};

const compareUnsigned = (left: number[], right: number[]) => {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
};

const isEqualBytes = (left: number[], right: number[]) => compareUnsigned(left, right) === 0;

const getSetElements = (value: Value) =>
  typeof value === "object" && value.kind === "MixedSet"
    ? value.elements
    : toFiniteSet(value).elements;

class Encoder {
  private readonly bytes: number[] = [];
  private readonly operator: string;

  private constructor(operator: string) {
    this.operator = operator;
  }

  static encode(value: Value, operator: string) {
    const encoder = new Encoder(operator);
    encoder.writeValue(value);
    return encoder.bytes;
  }

  private writeValue(value: Value) {
    if (typeof value === "number") return this.writeInteger(value);
    if (typeof value === "boolean") return this.writeBytes([value ? 0xf5 : 0xf4]);
    if (typeof value === "string") return this.writeText(value);
    if (value.kind === "ModelValue") {
      this.writeHead(TAG, TAG_MODEL_VALUE);
      return this.writeText(value.name);
    }
    if (value.kind === "LazyFunction") {
      if (!isFiniteSet(value.domain)) {
        throw this.createCannotEncodeError("a function with the infinite domain", value.domain);
      }
      return this.writeFunction(toFiniteFunction(value));
    }
    const className = getJavaClassName(value);
    if (className === "TupleValue") return this.writeArray(toFiniteFunction(value).range);
    if (className === "RecordValue" || className === "FcnRcdValue") {
      return this.writeFunction(toFiniteFunction(value));
    }
    if (isTlcEnumerable(value)) {
      if (!isFiniteSet(value)) throw this.createCannotEncodeError("an infinite set", value);
      return this.writeSet(getSetElements(value));
    }
    throw this.createCannotEncodeError(getKindString(value), value);
  }

  private writeFunction(functionValue: FunctionValue) {
    const form = getFunctionValue(functionValue);
    const functionClass = getFunctionClass(form);
    if (functionClass === "tuple") return this.writeArray(form.range);
    const isRecord = functionClass === "record";
    const keys = this.encodeEach(form.domain);
    const order = keys.map((_key, index) => index);
    order.sort((left, right) => compareUnsigned(keys[left], keys[right]));
    if (!isRecord) this.writeHead(TAG, TAG_FUNCTION);
    this.writeHead(isRecord ? MAP : ARRAY, keys.length);
    for (const index of order) {
      if (!isRecord) this.writeHead(ARRAY, 2);
      this.writeBytes(keys[index]);
      this.writeValue(form.range[index]);
    }
  }

  private writeArray(elements: Value[]) {
    this.writeHead(ARRAY, elements.length);
    for (const element of elements) this.writeValue(element);
  }

  private writeSet(elements: Value[]) {
    const items = this.encodeEach(elements);
    items.sort(compareUnsigned);
    let count = 0;
    for (const item of items) {
      if (count === 0 || !isEqualBytes(item, items[count - 1])) items[count++] = item;
    }
    this.writeHead(TAG, TAG_SET);
    this.writeHead(ARRAY, count);
    for (let index = 0; index < count; index++) this.writeBytes(items[index]);
  }

  private encodeEach(values: Value[]) {
    return values.map((value) => Encoder.encode(value, this.operator));
  }

  private writeInteger(value: number) {
    if (value >= 0) return this.writeHead(UNSIGNED, value);
    this.writeHead(NEGATIVE, -1 - value);
  }

  private writeText(text: string) {
    if (!text.isWellFormed()) {
      throw new TlaModuleError(
        `${this.operator} cannot encode a string that contains an unpaired UTF-16 surrogate.`,
      );
    }
    const utf8 = new TextEncoder().encode(text);
    this.writeHead(TEXT, utf8.length);
    this.writeBytes(utf8);
  }

  private writeHead(major: number, argument: number) {
    const initial = major << 5;
    if (argument < 24) {
      this.bytes.push(initial | argument);
      return;
    }
    if (argument <= 0xff) {
      this.bytes.push(initial | 24, argument);
      return;
    }
    if (argument <= 0xffff) {
      this.bytes.push(initial | 25, argument >>> 8, argument & 0xff);
      return;
    }
    this.bytes.push(
      initial | 26,
      argument >>> 24,
      (argument >>> 16) & 0xff,
      (argument >>> 8) & 0xff,
      argument & 0xff,
    );
  }

  private writeBytes(bytes: Iterable<number>) {
    for (const byte of bytes) this.bytes.push(byte);
  }

  private createCannotEncodeError(kind: string, value: Value) {
    return new TlaModuleError(`${this.operator} cannot encode ${kind}:\n${formatForError(value)}`);
  }
}

const UTF_8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class Decoder {
  private readonly input: Uint8Array;
  private readonly prefix: string;
  private position = 0;
  private owed = 0;
  private modelValues: Map<string, ModelValue> | undefined;

  constructor(input: Uint8Array, prefix: string) {
    this.input = input;
    this.prefix = prefix;
  }

  readDocument() {
    const value = this.readItem();
    if (this.position !== this.input.length) {
      throw this.createError(this.position, "there are bytes after the first CBOR data item");
    }
    return value;
  }

  private readItem(): Value {
    const start = this.position;
    const initial = this.readInitial();
    const major = initial >>> 5;
    if (major === SIMPLE) return this.readSimple(start, initial & 0x1f);
    const argument = this.readArgument(start, major, initial & 0x1f);
    switch (major) {
      case UNSIGNED:
      case NEGATIVE:
        return this.readInteger(start, argument, major === NEGATIVE);
      case BYTES:
        throw this.createError(start, "a byte string has no TLA+ counterpart");
      case TEXT:
        return rankString(this.readText(start, argument));
      case ARRAY:
        return createTuple(this.readItems(this.checkCount(start, argument, 1)));
      case MAP: {
        const count = this.checkCount(start, argument, 2);
        const keys = Array.from<Value>({ length: count });
        const values = Array.from<Value>({ length: count });
        this.owed += 2 * count;
        for (let index = 0; index < count; index++) {
          keys[index] = this.readMember();
          values[index] = this.readMember();
        }
        return this.buildFunction(start, keys, values);
      }
      default:
        return this.readTagged(start, argument);
    }
  }

  private readSimple(start: number, additional: number): Value {
    switch (additional) {
      case 20:
        return false;
      case 21:
        return true;
      case 22:
        throw this.createError(start, "null has no TLA+ counterpart");
      case 23:
        throw this.createError(start, "undefined has no TLA+ counterpart");
      case 25:
      case 26:
      case 27:
        throw this.createError(start, "TLC cannot represent a floating-point number");
      case 28:
      case 29:
      case 30:
      case 31:
        throw this.createNotWellFormedError(start);
      default:
        throw this.createError(start, "a CBOR simple value has no TLA+ counterpart");
    }
  }

  private readTagged(start: number, tag: bigint) {
    if (tag === BigInt(TAG_MODEL_VALUE)) {
      const textStart = this.position;
      const initial = this.readInitial();
      if (initial >>> 5 !== TEXT)
        throw this.createError(start, "tag 39 must enclose a text string");
      return this.getModelValue(
        start,
        this.readText(textStart, this.readArgument(textStart, TEXT, initial & 0x1f)),
      );
    }
    if (tag === BigInt(TAG_SET)) {
      return this.buildSet(
        start,
        this.readItems(this.readArrayHead(start, "tag 258 must enclose an array")),
      );
    }
    if (tag === BigInt(TAG_FUNCTION)) {
      const complaint = `tag ${TAG_FUNCTION} must enclose an array of [key, value] arrays`;
      const count = this.readArrayHead(start, complaint);
      const keys = Array.from<Value>({ length: count });
      const values = Array.from<Value>({ length: count });
      this.owed += count;
      for (let index = 0; index < count; index++) {
        this.owed--;
        if (this.readArrayHead(start, complaint) !== 2) throw this.createError(start, complaint);
        this.owed += 2;
        keys[index] = this.readMember();
        values[index] = this.readMember();
      }
      return this.buildFunction(start, keys, values);
    }
    throw this.createError(start, `tag ${tag} has no TLA+ counterpart`);
  }

  private readArrayHead(start: number, complaint: string) {
    const headStart = this.position;
    const initial = this.readInitial();
    if (initial >>> 5 !== ARRAY) throw this.createError(start, complaint);
    return this.checkCount(headStart, this.readArgument(headStart, ARRAY, initial & 0x1f), 1);
  }

  private buildFunction(start: number, keys: Value[], values: Value[]) {
    const order = this.getDistinctOrder(start, keys, "key");
    return getFunctionValue(
      createSortedFunction(
        order.map((index) => keys[index]),
        order.map((index) => values[index]),
      ),
    );
  }

  private buildSet(start: number, elements: Value[]) {
    const order = this.getDistinctOrder(start, elements, "element");
    return createSortedSet(order.map((index) => elements[index]));
  }

  private getDistinctOrder(start: number, items: Value[], what: string) {
    const order = items.map((_item, index) => index);
    order.sort((left, right) => {
      try {
        return compareValues(items[left], items[right]);
      } catch (error) {
        if (!(error instanceof TlaEvaluationError)) throw error;
        throw this.createError(
          start,
          `TLC cannot compare the ${what}s ${formatForError(items[Math.min(left, right)])} and ${formatForError(items[Math.max(left, right)])}`,
        );
      }
    });
    for (let index = 1; index < order.length; index++) {
      if (compareValues(items[order[index - 1]], items[order[index]]) === 0) {
        throw this.createError(
          start,
          `the ${what} ${formatForError(items[order[index]])} occurs twice`,
        );
      }
    }
    return order;
  }

  private readInteger(start: number, argument: bigint, isNegative: boolean) {
    if (argument > MAXIMUM_INTEGER) {
      throw this.createError(
        start,
        `the integer ${isNegative ? -argument - 1n : argument} is outside TLC's range -2147483648..2147483647`,
      );
    }
    const value = Number(argument);
    return isNegative ? -1 - value : value;
  }

  private readText(start: number, length: bigint) {
    const count = this.checkCount(start, length, 1);
    const text = (() => {
      try {
        return UTF_8_DECODER.decode(this.input.subarray(this.position, this.position + count));
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw this.createError(start, "a text string is not valid UTF-8");
      }
    })();
    this.position += count;
    return text;
  }

  private getModelValue(start: number, name: string) {
    this.modelValues ??= new Map(getModelValues().map((value) => [value.name, value]));
    const modelValue = this.modelValues.get(name);
    if (modelValue === undefined) {
      throw new TlaModuleError(
        `${this.getMessage(start, `the model value ${name} is not defined in the model`)} Declare it in the .cfg or create it with TLCExt!TLCModelValue("${name}").`,
      );
    }
    return modelValue;
  }

  private readItems(count: number) {
    this.owed += count;
    return Array.from({ length: count }, () => this.readMember());
  }

  private readMember() {
    this.owed--;
    return this.readItem();
  }

  private readInitial() {
    if (this.position === this.input.length) {
      throw this.createError(this.position, "the input ends inside a CBOR data item");
    }
    return this.input[this.position++];
  }

  private readArgument(start: number, major: number, additional: number) {
    if (additional < 24) return BigInt(additional);
    if (additional === 31 && BYTES <= major && major <= MAP) {
      throw this.createError(start, "indefinite-length items are not supported");
    }
    if (additional > 27) throw this.createNotWellFormedError(start);
    const size = 1 << (additional - 24);
    if (this.input.length - this.position < size) {
      throw this.createError(start, "the input ends inside a CBOR data item");
    }
    let argument = 0n;
    for (let index = 0; index < size; index++) {
      argument = (argument << 8n) | BigInt(this.input[this.position++]);
    }
    return argument;
  }

  private checkCount(start: number, count: bigint, minimumBytesPerItem: number) {
    const available = Math.trunc(
      (this.input.length - this.position - this.owed) / minimumBytesPerItem,
    );
    if (count > BigInt(available)) {
      throw this.createError(start, "the input ends inside a CBOR data item");
    }
    return Number(count);
  }

  private createNotWellFormedError(start: number) {
    return this.createError(
      start,
      `the initial byte 0x${this.input[start].toString(16).padStart(2, "0")} is not well-formed`,
    );
  }

  private createError(offset: number, problem: string) {
    return new TlaModuleError(this.getMessage(offset, problem));
  }

  private getMessage(offset: number, problem: string) {
    return `${this.prefix}: ${problem} at byte ${offset}.`;
  }
}

const createNotBytesError = (value: Value) =>
  new TlaModuleError(
    `The argument of FromCBOR should be a sequence of integers in 0..255, but instead it is:\n${formatForError(value)}`,
  );

export const createCborOperators = (files: FileSystem): Builtin[] => [
  overrideWithJava(
    defineOperator("ToCBOR", 1, (args) =>
      createTuple(Encoder.encode(getValue(args, 0, "ToCBOR"), "ToCBOR")),
    ),
    "public static tlc2.value.impl.TupleValue tlc2.overrides.CBOR.toCBOR(tlc2.value.impl.Value)",
  ),
  overrideWithJava(
    defineOperator("FromCBOR", 1, (args) => {
      const bytes = getValue(args, 0, "FromCBOR");
      const elements = getSequenceElements(bytes);
      if (elements === undefined) throw createNotBytesError(bytes);
      const input = new Uint8Array(elements.length);
      for (let index = 0; index < input.length; index++) {
        const element = elements[index];
        const byte = typeof element === "number" ? element : -1;
        if (byte < 0 || byte > 255) throw createNotBytesError(bytes);
        input[index] = byte;
      }
      return new Decoder(input, "FromCBOR").readDocument();
    }),
    "public static tlc2.value.impl.Value tlc2.overrides.CBOR.fromCBOR(tlc2.value.impl.Value)",
  ),
  overrideWithJava(
    defineOperator("CBORSerialize", 2, (args) => {
      const path = getValue(args, 0, "CBORSerialize");
      if (typeof path !== "string") {
        throw createModuleArgumentError("first", "CBORSerialize", "string", path);
      }
      const bytes = Encoder.encode(getValue(args, 1, "CBORSerialize"), "CBORSerialize");
      try {
        makeParentDirectory(files, path);
        files.writeFile?.(path, new Uint8Array(bytes));
      } catch (error) {
        if (!(error instanceof TlaFileError)) throw error;
        throw new TlaModuleError(
          `CBORSerialize could not write ${path}: ${getNioException(error)}.`,
        );
      }
      return true;
    }),
    "public static tlc2.value.impl.BoolValue tlc2.overrides.CBOR.serialize(tlc2.value.impl.Value,tlc2.value.impl.Value)",
  ),
  overrideWithJava(
    defineOperator("CBORDeserialize", 1, (args) => {
      const path = getValue(args, 0, "CBORDeserialize");
      if (typeof path !== "string") {
        throw new TlaModuleError(
          `The argument of CBORDeserialize should be a string, but instead it is:\n${formatForError(path)}`,
        );
      }
      const bytes = (() => {
        try {
          return files.readFile?.(path);
        } catch (error) {
          if (!(error instanceof TlaFileError)) throw error;
          throw new TlaModuleError(
            `CBORDeserialize could not read ${path}: ${getNioException(error)}.`,
          );
        }
      })();
      if (bytes === undefined) {
        throw new TlaModuleError(
          `CBORDeserialize could not read ${path}: the file does not exist.`,
        );
      }
      return new Decoder(bytes, `CBORDeserialize could not read ${path}`).readDocument();
    }),
    "public static tlc2.value.impl.Value tlc2.overrides.CBOR.deserialize(tlc2.value.impl.Value)",
  ),
];
