import { createChangedFunction, createTuple, updateFunction, type Value } from "../values";
import { registers } from "./engine";
import { FIELDS, getFieldOf, getFunction, getList, getNumber, getString } from "./heap";
import { isEmptyModel } from "./native-values";

const PAGE_BYTES = 256;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const NUMBER_ARRAYS = [
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  ...(typeof Float16Array === "function" ? [Float16Array] : []),
];

const getBufferId = (view: Value) =>
  getNumber(getFieldOf(getFieldOf(view, FIELDS.buffer), FIELDS.id));
const getOffset = (view: Value) => getNumber(getFieldOf(view, FIELDS.byteOffset));
const getPages = (slots: Value) =>
  getFunction(getFieldOf(getFieldOf(slots, FIELDS.data), FIELDS.pages));

export class NBuffer {
  readonly slots: Value;
  readonly pages: Value[];

  constructor(slots: Value) {
    this.slots = slots;
    this.pages = getList(getPages(slots)).slice();
  }

  write(offset: number, bytes: Uint8Array, size: number) {
    const original = getList(getPages(this.slots));
    let copied = 0;
    while (copied < size) {
      const position = Math.floor((offset + copied) / PAGE_BYTES);
      const start = (offset + copied) % PAGE_BYTES;
      if (this.pages[position] === original[position]) {
        this.pages[position] = createTuple(getList(original[position]).slice());
      }
      const page = getList(this.pages[position]);
      const count = Math.min(size - copied, PAGE_BYTES - start);
      for (let index = 0; index < count; index++) page[start + index] = bytes[copied + index];
      copied += count;
    }
  }

  toTla() {
    return updateFunction(this.slots, ["data", "pages"], 0, (pages) =>
      createChangedFunction(getFunction(pages), this.pages),
    );
  }
}

const getSlots = (buffer: Value | NBuffer) => (buffer instanceof NBuffer ? buffer.slots : buffer);

const getViewLength = (view: Value, buffer: Value | NBuffer, size: number) => {
  const slots = getSlots(buffer);
  if (getFieldOf(slots, FIELDS.detached)) return undefined;
  const bytes = getNumber(getFieldOf(getFieldOf(slots, FIELDS.data), FIELDS.size));
  const offset = getOffset(view);
  if (offset > bytes) return undefined;
  const available = Math.floor((bytes - offset) / size);
  const length = getFieldOf(view, FIELDS.arrayLength);
  if (isEmptyModel(length)) return available;
  const fixed = getNumber(length);
  return fixed <= available ? fixed : undefined;
};

const readBytes = (buffer: Value | NBuffer, offset: number, bytes: Uint8Array, size: number) => {
  const pages = buffer instanceof NBuffer ? buffer.pages : getList(getPages(buffer));
  let copied = 0;
  while (copied < size) {
    const start = (offset + copied) % PAGE_BYTES;
    const page = getList(pages[Math.floor((offset + copied) / PAGE_BYTES)]);
    const count = Math.min(size - copied, PAGE_BYTES - start);
    for (let index = 0; index < count; index++)
      bytes[copied + index] = getNumber(page[start + index]);
    copied += count;
  }
};

const storeBytes = (
  id: number,
  buffer: Value | NBuffer,
  offset: number,
  bytes: Uint8Array,
  size: number,
) => {
  if (size === 0) return;
  const writable = buffer instanceof NBuffer ? buffer : new NBuffer(buffer);
  writable.write(offset, bytes, size);
  registers.nativeHeap.setSlots(id, writable);
};

const sortNumbers = (array: InstanceType<(typeof NUMBER_ARRAYS)[number]>, bytes: Uint8Array) => {
  array.sort();
  // V8 can retain NaN payloads when sorting. JS.tla's FloatBits always emits a positive quiet NaN.
  const size = array.BYTES_PER_ELEMENT;
  const high = size === 2 ? 0x7e00 : size === 4 ? 0x7fc0 : 0x7ff8;
  for (let index = array.length - 1; index >= 0 && Number.isNaN(array[index]); index--) {
    const end = (index + 1) * size;
    bytes.fill(0, index * size, end - 2);
    bytes[end - 2] = high & 255;
    bytes[end - 1] = high >>> 8;
  }
};

export const createTypedArrays = () => {
  const scratch = new Uint8Array(8);
  const formats = new Map(
    NUMBER_ARRAYS.map((ArrayType) => [
      ArrayType.name,
      { ArrayType, element: new ArrayType(scratch.buffer) },
    ]),
  );
  const getFormat = (view: Value) => formats.get(getString(getFieldOf(view, FIELDS.name)));
  const getLength = (id: number) => {
    const heap = registers.nativeHeap;
    const view = heap.getSlots(id);
    const format = getFormat(view);
    if (!format) return undefined;
    return (
      getViewLength(
        view,
        heap.getBufferSlots(getBufferId(view)),
        format.ArrayType.BYTES_PER_ELEMENT,
      ) ?? 0
    );
  };
  const read = (id: number, index: number) => {
    const heap = registers.nativeHeap;
    const view = heap.getSlots(id);
    const format = getFormat(view);
    if (!format || !IS_LITTLE_ENDIAN) return undefined;
    const buffer = heap.getBufferSlots(getBufferId(view));
    const size = format.ArrayType.BYTES_PER_ELEMENT;
    if (index >= (getViewLength(view, buffer, size) ?? 0)) return undefined;
    readBytes(buffer, getOffset(view) + index * size, scratch, size);
    return format.element[0];
  };
  const write = (id: number, index: number, value: number) => {
    const heap = registers.nativeHeap;
    const view = heap.getSlots(id);
    const format = getFormat(view);
    if (!format || !IS_LITTLE_ENDIAN || Number.isNaN(value)) return false;
    const bufferId = getBufferId(view);
    const buffer = heap.getBufferSlots(bufferId);
    const size = format.ArrayType.BYTES_PER_ELEMENT;
    if (
      getFieldOf(getSlots(buffer), FIELDS.immutable) ||
      index >= (getViewLength(view, buffer, size) ?? 0)
    )
      return false;
    format.element[0] = value;
    storeBytes(bufferId, buffer, getOffset(view) + index * size, scratch, size);
    return true;
  };
  const updateAll = (id: number, fill: number | undefined) => {
    const heap = registers.nativeHeap;
    const view = heap.getSlots(id);
    const format = getFormat(view);
    if (!format || !IS_LITTLE_ENDIAN || Number.isNaN(fill)) return false;
    const bufferId = getBufferId(view);
    const buffer = heap.getBufferSlots(bufferId);
    if (getFieldOf(getSlots(buffer), FIELDS.immutable)) return false;
    const length = getViewLength(view, buffer, format.ArrayType.BYTES_PER_ELEMENT);
    if (length === undefined) return false;
    const array = new format.ArrayType(length);
    const bytes = new Uint8Array(array.buffer);
    const offset = getOffset(view);
    if (fill === undefined) {
      readBytes(buffer, offset, bytes, bytes.length);
      sortNumbers(array, bytes);
    } else {
      array.fill(fill);
    }
    storeBytes(bufferId, buffer, offset, bytes, bytes.length);
    return true;
  };
  return {
    getLength,
    read,
    write,
    sort: (id: number) => updateAll(id, undefined),
    fill: updateAll,
  };
};
