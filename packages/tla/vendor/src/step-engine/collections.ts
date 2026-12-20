import { createRecord, createTuple, updateFunction, type Value } from "../values";
import { registers } from "./engine";
import { FIELDS, getFieldOf, getList, type Field } from "./heap";
import { fromTla, isEmptyModel, isPlain, toTla, type NativeValue } from "./native-values";

export class NCollection {
  private slots: Value;
  private readonly field: Field;
  private readonly positions = new Map<NativeValue, number>();
  private entries: Value[];
  private isCopied = false;

  private constructor(slots: Value, field: Field) {
    this.slots = slots;
    this.field = field;
    this.entries = getList(getFieldOf(slots, field));
  }

  static read(slots: Value, field: Field) {
    const collection = new NCollection(slots, field);
    for (let index = 0; index < collection.entries.length; index++) {
      const entry = collection.entries[index];
      if (isEmptyModel(entry)) continue;
      const key = fromTla(field === FIELDS.mapData ? getFieldOf(entry, FIELDS.key) : entry);
      if (!isPlain(key)) return undefined;
      collection.positions.set(key, index);
    }
    return collection;
  }

  get size() {
    return this.positions.size;
  }

  get length() {
    return this.entries.length;
  }

  getEntry(index: number) {
    return this.entries[index];
  }

  has(key: NativeValue) {
    return this.positions.has(key);
  }

  get(key: NativeValue) {
    const index = this.positions.get(key);
    return index === undefined ? undefined : fromTla(getFieldOf(this.entries[index], FIELDS.value));
  }

  clear() {
    this.positions.clear();
    this.getWritableEntries().fill(registers.constants.empty);
  }

  delete(key: NativeValue) {
    const index = this.positions.get(key);
    if (index === undefined) return false;
    this.positions.delete(key);
    this.getWritableEntries()[index] = registers.constants.empty;
    return true;
  }

  put(key: NativeValue, value: NativeValue) {
    const index = this.positions.get(key);
    if (index !== undefined) {
      if (this.field === FIELDS.setData) return false;
      this.getWritableEntries()[index] = updateFunction(this.entries[index], ["value"], 0, () =>
        toTla(value),
      );
      return true;
    }
    const canonical = toTla(Object.is(key, -0) ? 0 : key);
    this.positions.set(key, this.entries.length);
    this.getWritableEntries().push(
      this.field === FIELDS.mapData
        ? createRecord([
            ["key", canonical],
            ["value", toTla(value)],
          ])
        : canonical,
    );
    return true;
  }

  private getWritableEntries() {
    if (!this.isCopied) {
      this.entries = this.entries.slice();
      this.isCopied = true;
    }
    return this.entries;
  }

  toTla() {
    if (!this.isCopied) return this.slots;
    this.slots = updateFunction(this.slots, [this.field.name], 0, () => createTuple(this.entries));
    this.isCopied = false;
    return this.slots;
  }
}
