import { getErrorCode } from "../errors";
import { fileSystem } from "../file-system";

const STATE = 0;
const CHECKED_EXPORT = 1;
const LENGTH = 2;

const HOLDING = 1;
const RELEASED = 2;
const TAKEN = 3;

const RECORD_HEADER = 5;
const MAX_HELD_BYTES = 2 ** 28;

const PIPE_DESCRIPTOR = 3;

export const PIPED_RECORD = { release: 3, clear: 4, mark: 5, checked: 6, outOfHeap: 7 } as const;

export interface SharedHeldOutput {
  kind: "shared";
  control: Int32Array;
  bytes: SharedArrayBuffer;
}

interface PipedHeldOutput {
  kind: "piped";
  isHolding: boolean;
  length: number;
}

export type HeldOutput = SharedHeldOutput | PipedHeldOutput;

export const createHeldOutput = (): SharedHeldOutput => {
  const control = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
  control[STATE] = HOLDING;
  control[CHECKED_EXPORT] = -1;
  return {
    kind: "shared",
    control,
    bytes: new SharedArrayBuffer(0, { maxByteLength: MAX_HELD_BYTES }),
  };
};

export const createPipedOutput = (): PipedHeldOutput => ({
  kind: "piped",
  isHolding: true,
  length: 0,
});

const isHeldOutput = (value: unknown): value is HeldOutput => {
  if (typeof value !== "object" || value === null) return false;
  return Reflect.get(value, "kind") === "piped"
    ? typeof Reflect.get(value, "isHolding") === "boolean" &&
        typeof Reflect.get(value, "length") === "number"
    : Reflect.get(value, "control") instanceof Int32Array &&
        Reflect.get(value, "bytes") instanceof SharedArrayBuffer;
};

const getWorkerData = (key: string): unknown =>
  Reflect.get(Object(process.getBuiltinModule("node:worker_threads").workerData), key);

export const getHeldOutput = () => {
  const held = getWorkerData("heldOutput");
  return isHeldOutput(held) ? held : undefined;
};

export const getHeldExports = (): ReadonlyMap<number, string> => {
  const indexes = getWorkerData("heldExports");
  const heapMb =
    process.getBuiltinModule("node:worker_threads").resourceLimits.maxOldGenerationSizeMb;
  return new Map(
    (Array.isArray(indexes) ? indexes : []).flatMap((index): [number, string][] =>
      typeof index === "number"
        ? [[index, `its check ran out of Node's default heap of ${heapMb} MB`]]
        : [],
    ),
  );
};

export const writeAll = (descriptor: number, bytes: Uint8Array) => {
  let written = 0;
  while (written < bytes.length) {
    try {
      written += fileSystem.writeSync(descriptor, bytes, written);
    } catch (error) {
      if (getErrorCode(error) !== "EAGAIN") throw error;
    }
  }
};

const writeRecord = (kind: number, value: number, bytes: Uint8Array = new Uint8Array(0)) => {
  const record = new Uint8Array(RECORD_HEADER + bytes.length);
  record[0] = kind;
  new DataView(record.buffer).setUint32(1, value, true);
  record.set(bytes, RECORD_HEADER);
  writeAll(PIPE_DESCRIPTOR, record);
};

export const reportFileChecked = (exitCode: number) => writeRecord(PIPED_RECORD.checked, exitCode);

export const reportOutOfHeap = () => writeRecord(PIPED_RECORD.outOfHeap, 0);

export const createRecordReader = (
  onRecord: (kind: number, value: number, bytes: Uint8Array) => void,
) => {
  let pending = new Uint8Array(0);
  return (chunk: Uint8Array) => {
    const joined = new Uint8Array(pending.length + chunk.length);
    joined.set(pending);
    joined.set(chunk, pending.length);
    const header = new DataView(joined.buffer);
    let offset = 0;
    while (offset + RECORD_HEADER <= joined.length) {
      const kind = joined[offset];
      const value = header.getUint32(offset + 1, true);
      const end = offset + RECORD_HEADER + (kind <= 2 ? value : 0);
      if (end > joined.length) break;
      onRecord(kind, value, joined.subarray(offset + RECORD_HEADER, end));
      offset = end;
    }
    pending = joined.slice(offset);
  };
};

const takeHeldOutput = (held: SharedHeldOutput, next: number) => {
  if (Atomics.compareExchange(held.control, STATE, HOLDING, next) !== HOLDING) return false;
  Atomics.notify(held.control, STATE);
  return true;
};

const writeHeldOutput = (held: SharedHeldOutput) => {
  const length = Atomics.load(held.control, LENGTH);
  const view = new Uint8Array(held.bytes);
  const header = new DataView(held.bytes);
  for (let offset = 0; offset < length;) {
    const end = offset + RECORD_HEADER + header.getUint32(offset + 1, true);
    writeAll(view[offset], view.subarray(offset + RECORD_HEADER, end));
    offset = end;
  }
};

export const releaseHeldOutput = (held: HeldOutput) => {
  if (held.kind === "shared") {
    if (takeHeldOutput(held, RELEASED)) writeHeldOutput(held);
    return;
  }
  if (!held.isHolding) return;
  held.isHolding = false;
  writeRecord(PIPED_RECORD.release, 0);
};

export const streamWorkerOutput = () => {
  const held = getHeldOutput();
  if (held !== undefined) releaseHeldOutput(held);
};

export const flushHeldOutput = (held: SharedHeldOutput) => {
  if (takeHeldOutput(held, TAKEN)) writeHeldOutput(held);
};

const dropHeldOutput = (held: SharedHeldOutput) => {
  takeHeldOutput(held, TAKEN);
};

const isHolding = (held: SharedHeldOutput) => Atomics.load(held.control, STATE) === HOLDING;

export const holdWrite = (held: HeldOutput, descriptor: number, bytes: Uint8Array) => {
  if (held.kind === "piped") {
    if (held.isHolding) {
      held.length += RECORD_HEADER + bytes.length;
      if (held.length > MAX_HELD_BYTES) releaseHeldOutput(held);
    }
    writeRecord(descriptor, bytes.length, bytes);
    return true;
  }
  if (!isHolding(held)) return false;
  const length = held.control[LENGTH];
  const end = length + RECORD_HEADER + bytes.length;
  if (end > held.bytes.maxByteLength) {
    releaseHeldOutput(held);
    return false;
  }
  if (end > held.bytes.byteLength) {
    held.bytes.grow(Math.min(held.bytes.maxByteLength, Math.max(end, 2 * held.bytes.byteLength)));
  }
  const view = new Uint8Array(held.bytes);
  view[length] = descriptor;
  new DataView(held.bytes).setUint32(length + 1, bytes.length, true);
  view.set(bytes, length + RECORD_HEADER);
  Atomics.store(held.control, LENGTH, end);
  return true;
};

export const clearHeldOutput = (held: HeldOutput) => {
  if (held.kind === "piped") {
    if (!held.isHolding) return false;
    held.length = 0;
    writeRecord(PIPED_RECORD.clear, 0);
    return true;
  }
  if (!isHolding(held)) return false;
  Atomics.store(held.control, LENGTH, 0);
  return true;
};

export const markCheckedExport = (held: HeldOutput, index: number) => {
  if (held.kind === "piped") {
    if (held.isHolding) writeRecord(PIPED_RECORD.mark, index);
    return;
  }
  Atomics.store(held.control, CHECKED_EXPORT, index);
};

const getCheckedExport = (held: SharedHeldOutput) =>
  isHolding(held) ? Atomics.load(held.control, CHECKED_EXPORT) : -1;

export const releaseOutOfHeap = (held: SharedHeldOutput, heldExports: readonly number[]) => {
  const checked = getCheckedExport(held);
  if (checked < 0) {
    flushHeldOutput(held);
    return undefined;
  }
  dropHeldOutput(held);
  return [...heldExports, checked];
};

export const waitForRelease = (held: SharedHeldOutput) => {
  const waited = Atomics.waitAsync(held.control, STATE, HOLDING);
  return waited.async ? waited.value.then(() => undefined) : Promise.resolve();
};
