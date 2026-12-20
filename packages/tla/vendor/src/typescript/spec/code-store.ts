import { TlaUnsupportedError } from "../../errors";
import { CODE_KINDS } from "../../lazy-body";
import { INFIX_OPERATORS } from "../../parser";
import { formatString } from "../../printer";
import { shareNumbers } from "../../dependencies";
import { decodeCodeUnits, isTlcInteger } from "../../values";

export { CODE_KINDS };

export type CodeNode = number;

export type Operand = CodeNode | string;

export const INLINE_PLACEMENT = 0;

const grow = <Items extends Uint8Array | Uint16Array | Int32Array>(
  items: Items,
  length: number,
  create: (size: number) => Items,
) => {
  if (length <= items.length) return items;
  const grown = create(Math.max(length, items.length * 2));
  grown.set(items);
  return grown;
};

const createInts = (size: number) => new Int32Array(size);

export interface CodeRows {
  kinds: Uint8Array;
  placements: Uint16Array;
  names: Int32Array;
  firsts: Int32Array;
  counts: Int32Array;
  operands: Int32Array;
  texts: readonly string[];
  hasNonTlcNumber?: boolean;
  simpleCheckFlags?: number;
}

export const shareCodeRows = (rows: CodeRows): CodeRows => ({
  kinds: shareNumbers(Uint8Array, rows.kinds),
  placements: shareNumbers(Uint16Array, rows.placements),
  names: shareNumbers(Int32Array, rows.names),
  firsts: shareNumbers(Int32Array, rows.firsts),
  counts: shareNumbers(Int32Array, rows.counts),
  operands: shareNumbers(Int32Array, rows.operands),
  texts: Array.from(rows.texts),
  hasNonTlcNumber: rows.hasNonTlcNumber,
});
export const TEXT_S = 0;
export const TEXT_CTX = 1;
export const TEXT_C = 2;
export const TEXT_R = 3;
export const TEXT_K = 4;
export const TEXT_NEG = 5;
export const TEXT_I = 6;
export const TEXT_M = 7;
export const TEXT_E = 8;
export const TEXT_TRUE = 9;
export const TEXT_FALSE = 10;
export const TEXT_INT = 11;
export const TEXT_FIN = 12;
export const TEXT_NZERO = 13;
export const TEXT_INF = 14;
export const TEXT_NAN = 15;
export const TEXT_UMINUS = 16;
export const TEXT_OK = 17;
export const TEXT_VAL = 18;
export const TEXT_IS_ABRUPT = 19;
export const TEXT_STR = 20;
export const TEXT_INTV = 21;
export const TEXT_BOOL = 22;
export const TEXT_NUM = 23;
export const TEXT_UNDEFINED = 24;
export const TEXT_NULL = 25;
export const TEXT_EMPTY = 26;
export const TEXT_ABSENT = 27;
export const TEXT_TO_BOOLEAN = 28;
export const TEXT_IS_NULLISH = 29;
export const TEXT_NOT = 30;
export const TEXT_COMPLETION = 31;
export const TEXT_ASSERT = 32;
export const TEXT_R0 = 33;
export const TEXT_LOCAL_VALUE = 48;
export const TEXT_PUT_VALUE_THEN = 49;
export const TEXT_GET_VALUE_THEN = 50;
export const TEXT_STATEMENT_RESULT = 51;

const STATIC_TEXTS: readonly string[] = [
  "s",
  "ctx",
  "c",
  "r",
  "k",
  "neg",
  "i",
  "m",
  "e",
  "TRUE",
  "FALSE",
  "int",
  "fin",
  "nzero",
  "inf",
  "nan",
  "-.",
  "Ok",
  "Val",
  "IsAbrupt",
  "Str",
  "IntV",
  "Bool",
  "Num",
  "Undefined",
  "Null",
  "Empty",
  "Absent",
  "ToBooleanValue",
  "IsNullish",
  "~",
  "Completion",
  "Assert",
  "r0",
  "r1",
  "r2",
  "r3",
  "r4",
  "r5",
  "r6",
  "r7",
  "r8",
  "r9",
  "True",
  "False",
  "Checked",
  "GetValue",
  "PutValue",
  "LocalValue",
  "PutValueThen",
  "GetValueThen",
  "StatementResult",
  "MemberReference",
  "LocalReference",
  "ResultThen",
];

const HAS_TEXT_NAME_KIND = new Uint8Array(24);
HAS_TEXT_NAME_KIND[CODE_KINDS.Number] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.String] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Identifier] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Apply] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.FieldAccess] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Definition] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Parameter] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Field] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.FieldStep] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Bound] = 1;
HAS_TEXT_NAME_KIND[CODE_KINDS.Units] = 1;

export class CodeStore {
  kinds: Uint8Array;
  placements: Uint16Array;
  names: Int32Array;
  firsts: Int32Array;
  counts: Int32Array;
  operands: Int32Array;
  size = 0;
  operandSize = 0;
  hasNonTlcNumber = false;
  simpleCheckFlags = 0;
  texts: string[] = [];
  readonly textIds = new Map<string, number>();
  readonly smallNumIds = new Int32Array(4096).fill(-1);
  readonly ascii1Ids = new Int32Array(128).fill(-1);
  readonly isPreinterned: boolean;

  constructor(shouldPreintern = true, initialCapacity = 1 << 16) {
    this.kinds = new Uint8Array(initialCapacity);
    this.placements = new Uint16Array(initialCapacity);
    this.names = new Int32Array(initialCapacity);
    this.firsts = new Int32Array(initialCapacity);
    this.counts = new Int32Array(initialCapacity);
    this.operands = new Int32Array(initialCapacity * 2);
    this.isPreinterned = shouldPreintern;
    if (shouldPreintern) {
      for (let index = 0; index < STATIC_TEXTS.length; index++) {
        const text = STATIC_TEXTS[index];
        this.texts.push(text);
        if (!this.textIds.has(text)) this.textIds.set(text, index);
        if (text.length === 1) this.ascii1Ids[text.charCodeAt(0)] = index;
      }
    }
  }

  getTextId(text: string) {
    if (text.length === 1) {
      const code = text.charCodeAt(0);
      if (code < 128) {
        const cached = this.ascii1Ids[code];
        if (cached !== -1) return cached;
        const id = this.texts.length;
        this.texts.push(text);
        this.textIds.set(text, id);
        this.ascii1Ids[code] = id;
        return id;
      }
    }
    const known = this.textIds.get(text);
    if (known !== undefined) return known;
    const id = this.texts.length;
    this.texts.push(text);
    this.textIds.set(text, id);
    return id;
  }

  addUniqueTextId(text: string) {
    const id = this.texts.length;
    this.texts.push(text);
    return id;
  }

  getSmallNumId(value: number) {
    const known = this.smallNumIds[value];
    if (known !== -1) return known;
    const id = this.getTextId(String(value));
    this.smallNumIds[value] = id;
    return id;
  }

  private growNodes(node: number) {
    this.kinds = grow(this.kinds, node + 1, (size) => new Uint8Array(size));
    this.placements = grow(this.placements, node + 1, (size) => new Uint16Array(size));
    this.names = grow(this.names, node + 1, createInts);
    this.firsts = grow(this.firsts, node + 1, createInts);
    this.counts = grow(this.counts, node + 1, createInts);
  }

  add0(kind: number, placement: number, name: number) {
    const node = this.size;
    if (node === this.kinds.length) this.growNodes(node);
    this.kinds[node] = kind;
    this.placements[node] = placement;
    this.names[node] = name;
    this.firsts[node] = this.operandSize;
    this.counts[node] = 0;
    this.size = node + 1;
    return node;
  }

  add1(kind: number, placement: number, name: number, firstOperand: number) {
    const node = this.size;
    if (node === this.kinds.length) this.growNodes(node);
    const first = this.operandSize;
    if (first + 1 > this.operands.length)
      this.operands = grow(this.operands, first + 1, createInts);
    this.operands[first] = firstOperand;
    this.kinds[node] = kind;
    this.placements[node] = placement;
    this.names[node] = name;
    this.firsts[node] = first;
    this.counts[node] = 1;
    this.size = node + 1;
    this.operandSize = first + 1;
    return node;
  }

  add2(kind: number, placement: number, name: number, firstOperand: number, secondOperand: number) {
    const node = this.size;
    if (node === this.kinds.length) this.growNodes(node);
    const first = this.operandSize;
    if (first + 2 > this.operands.length)
      this.operands = grow(this.operands, first + 2, createInts);
    this.operands[first] = firstOperand;
    this.operands[first + 1] = secondOperand;
    this.kinds[node] = kind;
    this.placements[node] = placement;
    this.names[node] = name;
    this.firsts[node] = first;
    this.counts[node] = 2;
    this.size = node + 1;
    this.operandSize = first + 2;
    return node;
  }

  add3(
    kind: number,
    placement: number,
    name: number,
    firstOperand: number,
    secondOperand: number,
    thirdOperand: number,
  ) {
    const node = this.size;
    if (node === this.kinds.length) this.growNodes(node);
    const first = this.operandSize;
    if (first + 3 > this.operands.length)
      this.operands = grow(this.operands, first + 3, createInts);
    this.operands[first] = firstOperand;
    this.operands[first + 1] = secondOperand;
    this.operands[first + 2] = thirdOperand;
    this.kinds[node] = kind;
    this.placements[node] = placement;
    this.names[node] = name;
    this.firsts[node] = first;
    this.counts[node] = 3;
    this.size = node + 1;
    this.operandSize = first + 3;
    return node;
  }

  addOperands(kind: number, placement: number, name: number, operands: readonly Operand[]) {
    const count = operands.length;
    const node = this.size;
    if (node === this.kinds.length) this.growNodes(node);
    const first = this.operandSize;
    if (first + count > this.operands.length)
      this.operands = grow(this.operands, first + count, createInts);
    this.kinds[node] = kind;
    this.placements[node] = placement;
    this.names[node] = name;
    this.firsts[node] = first;
    this.counts[node] = count;
    this.size = node + 1;
    this.operandSize = first + count;
    for (let position = 0; position < count; position++) {
      const value = toCode(operands[position]);
      this.operands[first + position] = value;
    }
    return node;
  }

  add(kind: number, placement: number, name: number, operands: readonly number[]) {
    const node = this.size;
    if (node === this.kinds.length) this.growNodes(node);
    const first = this.operandSize;
    const count = operands.length;
    if (first + count > this.operands.length)
      this.operands = grow(this.operands, first + count, createInts);
    for (let position = 0; position < count; position++) {
      this.operands[first + position] = operands[position];
    }
    this.kinds[node] = kind;
    this.placements[node] = placement;
    this.names[node] = name;
    this.firsts[node] = first;
    this.counts[node] = count;
    this.size = node + 1;
    this.operandSize = first + count;
    if (
      kind === CODE_KINDS.Number &&
      !this.hasNonTlcNumber &&
      !isTlcInteger(Number(this.texts[name]))
    ) {
      this.hasNonTlcNumber = true;
    }
    return node;
  }

  moveRows() {
    this.kinds = this.kinds.slice(0, this.size);
    this.placements = this.placements.slice(0, this.size);
    this.names = this.names.slice(0, this.size);
    this.firsts = this.firsts.slice(0, this.size);
    this.counts = this.counts.slice(0, this.size);
    this.operands = this.operands.slice(0, this.operandSize);
  }

  getRows(): CodeRows {
    return {
      kinds: this.kinds.slice(0, this.size),
      placements: this.placements.slice(0, this.size),
      names: this.names.slice(0, this.size),
      firsts: this.firsts.slice(0, this.size),
      counts: this.counts.slice(0, this.size),
      operands: this.operands.slice(0, this.operandSize),
      texts: [...this.texts],
      hasNonTlcNumber: this.hasNonTlcNumber,
    };
  }

  getRowsView(): CodeRows {
    return {
      kinds: this.kinds.subarray(0, this.size),
      placements: this.placements.subarray(0, this.size),
      names: this.names.subarray(0, this.size),
      firsts: this.firsts.subarray(0, this.size),
      counts: this.counts.subarray(0, this.size),
      operands: this.operands.subarray(0, this.operandSize),
      texts: this.texts,
      hasNonTlcNumber: this.hasNonTlcNumber,
    };
  }

  blitRows(rows: CodeRows, uniqueTextFlags?: Uint8Array): number {
    const nodeCount = rows.kinds.length;
    const opCount = rows.operands.length;
    const srcTexts = rows.texts;
    const srcTextCount = srcTexts.length;
    const textMap = new Int32Array(srcTextCount);
    const staticCount = STATIC_TEXTS.length;
    let startText = 0;
    if (
      this.isPreinterned &&
      srcTextCount >= staticCount &&
      srcTexts[0] === STATIC_TEXTS[0] &&
      srcTexts[staticCount - 1] === STATIC_TEXTS[staticCount - 1]
    ) {
      for (let i = 0; i < staticCount; i++) textMap[i] = i;
      startText = staticCount;
    }
    const dstTexts = this.texts;
    let isIdentityTexts = false;
    if (
      this.size === 0 &&
      dstTexts.length === staticCount &&
      startText === staticCount &&
      uniqueTextFlags !== undefined &&
      uniqueTextFlags.length === srcTextCount
    ) {
      isIdentityTexts = true;
      const textIds = this.textIds;
      const ascii1Ids = this.ascii1Ids;
      dstTexts.length = srcTextCount;
      for (let i = startText; i < srcTextCount; i++) {
        const text = srcTexts[i];
        dstTexts[i] = text;
        if (uniqueTextFlags[i] !== 1 && text.length < 4096) {
          textIds.set(text, i);
          if (text.length === 1) {
            const code = text.charCodeAt(0);
            if (code < 128) ascii1Ids[code] = i;
          }
        }
      }
    } else if (uniqueTextFlags !== undefined && uniqueTextFlags.length === srcTextCount) {
      for (let i = startText; i < srcTextCount; i++) {
        const text = srcTexts[i];
        if (uniqueTextFlags[i] === 1 || text.length >= 4096) {
          const id = dstTexts.length;
          dstTexts.push(text);
          textMap[i] = id;
        } else {
          textMap[i] = this.getTextId(text);
        }
      }
    } else {
      for (let i = startText; i < srcTextCount; i++) {
        const text = srcTexts[i];
        textMap[i] = text.length >= 4096 ? this.addUniqueTextId(text) : this.getTextId(text);
      }
    }
    const nodeOffset = this.size;
    const opOffset = this.operandSize;
    if (nodeOffset + nodeCount > this.kinds.length) this.growNodes(nodeOffset + nodeCount - 1);
    if (opOffset + opCount > this.operands.length) {
      this.operands = grow(this.operands, opOffset + opCount, createInts);
    }
    this.kinds.set(rows.kinds, nodeOffset);
    this.placements.set(rows.placements, nodeOffset);
    this.counts.set(rows.counts, nodeOffset);
    const dstNames = this.names;
    const srcNames = rows.names;
    const srcKinds = rows.kinds;
    const hasText = HAS_TEXT_NAME_KIND;
    if (opOffset === 0) {
      this.firsts.set(rows.firsts, nodeOffset);
      if (isIdentityTexts) {
        dstNames.set(srcNames, nodeOffset);
      } else {
        for (let i = 0; i < nodeCount; i++) {
          const name = srcNames[i];
          dstNames[nodeOffset + i] = hasText[srcKinds[i]] === 1 ? textMap[name] : name;
        }
      }
    } else {
      const dstFirsts = this.firsts;
      const srcFirsts = rows.firsts;
      for (let i = 0; i < nodeCount; i++) {
        const dstIdx = nodeOffset + i;
        const name = srcNames[i];
        dstNames[dstIdx] = hasText[srcKinds[i]] === 1 ? textMap[name] : name;
        dstFirsts[dstIdx] = srcFirsts[i] + opOffset;
      }
    }
    if (nodeOffset === 0) {
      this.operands.set(rows.operands, opOffset);
    } else {
      const dstOps = this.operands;
      const srcOps = rows.operands;
      for (let i = 0; i < opCount; i++) {
        dstOps[opOffset + i] = srcOps[i] + nodeOffset;
      }
    }
    this.size = nodeOffset + nodeCount;
    this.operandSize = opOffset + opCount;
    if (rows.hasNonTlcNumber === true) {
      this.hasNonTlcNumber = true;
    } else if (rows.hasNonTlcNumber === undefined && !this.hasNonTlcNumber) {
      for (let i = 0; i < nodeCount; i++) {
        if (srcKinds[i] === CODE_KINDS.Number && !isTlcInteger(Number(srcTexts[srcNames[i]]))) {
          this.hasNonTlcNumber = true;
          break;
        }
      }
    }
    return nodeOffset;
  }

  place(node: CodeNode, placement: number) {
    const copy = this.add0(this.kinds[node], placement, this.names[node]);
    this.firsts[copy] = this.firsts[node];
    this.counts[copy] = this.counts[node];
    return copy;
  }

  getOperand(node: CodeNode, position: number) {
    return this.operands[this.firsts[node] + position];
  }

  getName(node: CodeNode) {
    return this.texts[this.names[node]];
  }

  scanEveryNumberTlc() {
    for (let node = 0; node < this.size; node++) {
      if (
        this.kinds[node] === CODE_KINDS.Number &&
        !isTlcInteger(Number(this.texts[this.names[node]]))
      ) {
        return false;
      }
    }
    return true;
  }

  isEveryNumberTlc() {
    return !this.hasNonTlcNumber;
  }
}

let store = new CodeStore();

export const getCodeStore = () => store;

export const swapCodeStore = (next: CodeStore) => {
  const previous = store;
  store = next;
  return previous;
};

export const createCodeStoreFromRows = (rows: CodeRows): CodeStore => {
  const created = new CodeStore(false, 0);
  created.kinds = rows.kinds;
  created.placements = rows.placements;
  created.names = rows.names;
  created.firsts = rows.firsts;
  created.counts = rows.counts;
  created.operands = rows.operands;
  created.size = rows.kinds.length;
  created.operandSize = rows.operands.length;
  created.texts = Array.isArray(rows.texts) ? (rows.texts as string[]) : Array.from(rows.texts);
  created.hasNonTlcNumber =
    rows.hasNonTlcNumber !== undefined ? rows.hasNonTlcNumber : !created.scanEveryNumberTlc();
  created.simpleCheckFlags = rows.simpleCheckFlags ?? 0;
  return created;
};

export const installCodeStore = (rows?: CodeRows) => {
  store = rows === undefined ? new CodeStore(true) : createCodeStoreFromRows(rows);
  return store;
};

const add = (kind: number, name: string | number, operands: readonly number[]) =>
  store.add(
    kind,
    INLINE_PLACEMENT,
    typeof name === "string" ? store.getTextId(name) : name,
    operands,
  );

export const ref = (text: string) =>
  store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, store.getTextId(text));

export const dot = (record: Operand, field: string) =>
  store.add1(CODE_KINDS.FieldAccess, INLINE_PLACEMENT, store.getTextId(field), toCode(record));

export const toCode = (operand: Operand): CodeNode => {
  if (typeof operand !== "string") return operand;
  const length = operand.length;
  if (length === 1) {
    const code = operand.charCodeAt(0);
    if (code !== 46 && code < 128) {
      const id = store.ascii1Ids[code];
      if (id !== -1) return store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, id);
    }
  } else if (store.isPreinterned) {
    if (length === 3) {
      if (operand.charCodeAt(1) === 46) {
        const baseCode = operand.charCodeAt(0);
        const fieldCode = operand.charCodeAt(2);
        if (baseCode < 128 && fieldCode < 128) {
          const baseId = store.ascii1Ids[baseCode];
          const fieldId = store.ascii1Ids[fieldCode];
          if (baseId !== -1 && fieldId !== -1) {
            return store.add1(
              CODE_KINDS.FieldAccess,
              INLINE_PLACEMENT,
              fieldId,
              store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, baseId),
            );
          }
        }
      } else if (operand === "ctx") {
        return store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, TEXT_CTX);
      }
    } else if (length === 4 && operand.charCodeAt(2) === 46 && operand.charCodeAt(0) === 114) {
      const digit = operand.charCodeAt(1) - 48;
      const fieldCode = operand.charCodeAt(3);
      if (digit >= 0 && digit <= 9 && fieldCode < 128) {
        const fieldId = store.ascii1Ids[fieldCode];
        if (fieldId !== -1) {
          return store.add1(
            CODE_KINDS.FieldAccess,
            INLINE_PLACEMENT,
            fieldId,
            store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, TEXT_R0 + digit),
          );
        }
      }
    } else if (length === 5 && operand === "Empty") {
      return store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, TEXT_EMPTY);
    } else if (length === 9 && operand === "Undefined") {
      return store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, TEXT_UNDEFINED);
    }
  }
  const dotIndex = operand.indexOf(".");
  if (dotIndex === -1) return ref(operand);
  if (
    store.isPreinterned &&
    dotIndex === 3 &&
    operand.charCodeAt(0) === 99 &&
    operand.charCodeAt(1) === 116 &&
    operand.charCodeAt(2) === 120 &&
    operand.indexOf(".", 4) === -1
  ) {
    const field = operand.slice(4);
    return store.add1(
      CODE_KINDS.FieldAccess,
      INLINE_PLACEMENT,
      store.getTextId(field),
      store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, TEXT_CTX),
    );
  }
  if (dotIndex === length - 2 && operand.charCodeAt(length - 1) === 115) {
    return store.add1(
      CODE_KINDS.FieldAccess,
      INLINE_PLACEMENT,
      TEXT_S,
      ref(operand.slice(0, dotIndex)),
    );
  }
  const nextDot = operand.indexOf(".", dotIndex + 1);
  if (nextDot === -1) {
    return dot(ref(operand.slice(0, dotIndex)), operand.slice(dotIndex + 1));
  }
  const fields = operand.split(".");
  let node = ref(fields[0]);
  for (let position = 1; position < fields.length; position++) node = dot(node, fields[position]);
  return node;
};

const toCodes = (operands: readonly Operand[]) => {
  const length = operands.length;
  const result: CodeNode[] = [];
  result.length = length;
  for (let index = 0; index < length; index++) result[index] = toCode(operands[index]);
  return result;
};

export const numeral = (value: number): CodeNode => {
  if (value < 0)
    return store.add1(CODE_KINDS.Apply, INLINE_PLACEMENT, TEXT_UMINUS, numeral(-value));
  if (value < 4096 && Number.isInteger(value)) {
    return store.add0(CODE_KINDS.Number, INLINE_PLACEMENT, store.getSmallNumId(value));
  }
  if (!isTlcInteger(value)) store.hasNonTlcNumber = true;
  return store.add0(CODE_KINDS.Number, INLINE_PLACEMENT, store.getTextId(String(value)));
};

export const string = (value: string) =>
  store.add0(CODE_KINDS.String, INLINE_PLACEMENT, store.getTextId(value));

export const stringUnique = (value: string) =>
  store.add0(CODE_KINDS.String, INLINE_PLACEMENT, store.addUniqueTextId(value));

export const applyStatic1 = (nameId: number, first: Operand) =>
  store.add1(CODE_KINDS.Apply, INLINE_PLACEMENT, nameId, toCode(first));

export const applyStatic2 = (nameId: number, first: Operand, second: Operand) =>
  store.add2(CODE_KINDS.Apply, INLINE_PLACEMENT, nameId, toCode(first), toCode(second));

export const applyStatic3 = (nameId: number, first: Operand, second: Operand, third: Operand) =>
  store.add3(
    CODE_KINDS.Apply,
    INLINE_PLACEMENT,
    nameId,
    toCode(first),
    toCode(second),
    toCode(third),
  );

export const apply = (operator: string, args: readonly Operand[]) => {
  const count = args.length;
  const nameId = store.getTextId(operator);
  if (count === 1) return store.add1(CODE_KINDS.Apply, INLINE_PLACEMENT, nameId, toCode(args[0]));
  if (count === 2)
    return store.add2(CODE_KINDS.Apply, INLINE_PLACEMENT, nameId, toCode(args[0]), toCode(args[1]));
  if (count === 3)
    return store.add3(
      CODE_KINDS.Apply,
      INLINE_PLACEMENT,
      nameId,
      toCode(args[0]),
      toCode(args[1]),
      toCode(args[2]),
    );
  return store.addOperands(CODE_KINDS.Apply, INLINE_PLACEMENT, nameId, args);
};

export const isCodeUnitText = (text: string) => {
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 && value <= 0xffff && String(value) === text;
};

const isCodeUnit = (node: CodeNode) =>
  store.kinds[node] === CODE_KINDS.Number &&
  store.placements[node] === INLINE_PLACEMENT &&
  isCodeUnitText(store.getName(node));

export const codeUnits = (text: string) =>
  text.length === 0
    ? store.add0(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0)
    : store.add0(CODE_KINDS.Units, INLINE_PLACEMENT, store.getTextId(text));

export const codeUnitsId = (textId: number) =>
  store.texts[textId].length === 0
    ? store.add0(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0)
    : store.add0(CODE_KINDS.Units, INLINE_PLACEMENT, textId);

export const tuple = (elements: readonly Operand[]) => {
  const length = elements.length;
  if (length === 0) return store.add0(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0);
  if (length === 1) {
    const first = toCode(elements[0]);
    if (isCodeUnit(first)) return codeUnits(String.fromCharCode(Number(store.getName(first))));
    return store.add1(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0, first);
  }
  if (length === 2) {
    const first = toCode(elements[0]);
    const second = toCode(elements[1]);
    if (isCodeUnit(first) && isCodeUnit(second)) {
      return codeUnits(
        String.fromCharCode(Number(store.getName(first)), Number(store.getName(second))),
      );
    }
    return store.add2(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0, first, second);
  }
  const codes = toCodes(elements);
  if (store.kinds[codes[0]] === CODE_KINDS.Number) {
    let isAllUnits = true;
    for (let index = 0; index < length; index++) {
      if (!isCodeUnit(codes[index])) {
        isAllUnits = false;
        break;
      }
    }
    if (isAllUnits) {
      const units: number[] = [];
      units.length = length;
      for (let index = 0; index < length; index++) {
        units[index] = Number(store.getName(codes[index]));
      }
      return codeUnits(decodeCodeUnits(units));
    }
  }
  if (length === 3)
    return store.add3(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0, codes[0], codes[1], codes[2]);
  return store.add(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0, codes);
};

export const subscript = (value: Operand, args: readonly Operand[]) =>
  args.length === 1
    ? store.add2(
        CODE_KINDS.FunctionApplication,
        INLINE_PLACEMENT,
        0,
        toCode(value),
        toCode(args[0]),
      )
    : add(CODE_KINDS.FunctionApplication, 0, [toCode(value), ...toCodes(args)]);

export const ifThen = (condition: Operand, consequent: Operand, alternative: Operand) =>
  store.add3(
    CODE_KINDS.If,
    INLINE_PLACEMENT,
    0,
    toCode(condition),
    toCode(consequent),
    toCode(alternative),
  );

export const letIn = (definitions: readonly CodeNode[], body: Operand) =>
  definitions.length === 1
    ? store.add2(CODE_KINDS.Let, INLINE_PLACEMENT, 0, definitions[0], toCode(body))
    : add(CODE_KINDS.Let, 0, [...definitions, toCode(body)]);

export const boundIn = (variable: string, values: Operand) =>
  store.add1(CODE_KINDS.Bound, INLINE_PLACEMENT, store.getTextId(variable), toCode(values));

export const functionOf = (bounds: readonly CodeNode[], body: Operand) =>
  bounds.length === 1
    ? store.add2(CODE_KINDS.FunctionConstruction, INLINE_PLACEMENT, 0, bounds[0], toCode(body))
    : add(CODE_KINDS.FunctionConstruction, 0, [...bounds, toCode(body)]);

export const setOf = (elements: readonly Operand[]) =>
  elements.length === 0
    ? store.add0(CODE_KINDS.SetEnumeration, INLINE_PLACEMENT, 0)
    : elements.length === 1
      ? store.add1(CODE_KINDS.SetEnumeration, INLINE_PLACEMENT, 0, toCode(elements[0]))
      : store.addOperands(CODE_KINDS.SetEnumeration, INLINE_PLACEMENT, 0, elements);

export const recordOf = (fields: readonly (readonly [string, Operand])[]) => {
  const count = fields.length;
  const node = store.size;
  if (node === store.kinds.length) store.add0(CODE_KINDS.Record, INLINE_PLACEMENT, 0);
  else {
    store.kinds[node] = CODE_KINDS.Record;
    store.placements[node] = INLINE_PLACEMENT;
    store.names[node] = 0;
    store.size = node + 1;
  }
  const first = store.operandSize;
  if (first + count > store.operands.length) {
    store.operands = grow(store.operands, first + count, createInts);
  }
  store.firsts[node] = first;
  store.counts[node] = count;
  store.operandSize = first + count;
  for (let index = 0; index < count; index++) {
    const field = fields[index];
    const value = toCode(field[1]);
    const fieldNode = store.add1(
      CODE_KINDS.Field,
      INLINE_PLACEMENT,
      store.getTextId(field[0]),
      value,
    );
    store.operands[first + index] = fieldNode;
  }
  return node;
};

export const getBool = (isTrue: boolean) =>
  store.add0(CODE_KINDS.Identifier, INLINE_PLACEMENT, isTrue ? TEXT_TRUE : TEXT_FALSE);

export const getLimbs = (value: bigint) => {
  if (value === 0n) return store.add0(CODE_KINDS.Tuple, INLINE_PLACEMENT, 0);
  const limbs: number[] = [];
  for (let rest = value; rest > 0n; rest >>= 15n) limbs.push(Number(rest & 32767n));
  return tuple(limbs.map(numeral));
};

const getNumberRecord = (
  kindId: number,
  isNegative: boolean,
  integer: number,
  mantissa: bigint,
  exponent: number,
) => {
  const kNode = store.add1(
    CODE_KINDS.Field,
    INLINE_PLACEMENT,
    TEXT_K,
    store.add0(CODE_KINDS.String, INLINE_PLACEMENT, kindId),
  );
  const negNode = store.add1(CODE_KINDS.Field, INLINE_PLACEMENT, TEXT_NEG, getBool(isNegative));
  const iNode = store.add1(CODE_KINDS.Field, INLINE_PLACEMENT, TEXT_I, numeral(integer));
  const mNode = store.add1(CODE_KINDS.Field, INLINE_PLACEMENT, TEXT_M, getLimbs(mantissa));
  const eNode = store.add1(CODE_KINDS.Field, INLINE_PLACEMENT, TEXT_E, numeral(exponent));
  const node = store.size;
  if (node === store.kinds.length) store.add0(CODE_KINDS.Record, INLINE_PLACEMENT, 0);
  else {
    store.kinds[node] = CODE_KINDS.Record;
    store.placements[node] = INLINE_PLACEMENT;
    store.names[node] = 0;
    store.size = node + 1;
  }
  const first = store.operandSize;
  if (first + 5 > store.operands.length) {
    store.operands = grow(store.operands, first + 5, createInts);
  }
  const operands = store.operands;
  operands[first] = kNode;
  operands[first + 1] = negNode;
  operands[first + 2] = iNode;
  operands[first + 3] = mNode;
  operands[first + 4] = eNode;
  store.firsts[node] = first;
  store.counts[node] = 5;
  store.operandSize = first + 5;
  return node;
};

const FLOAT64_VIEW = new DataView(new ArrayBuffer(8));

export const getNumber = (value: number) => {
  if (Number.isInteger(value) && value > -1073741824 && value < 1073741824) {
    if (value === 0 && Object.is(value, -0)) return getNumberRecord(TEXT_NZERO, true, 0, 0n, 0);
    return getNumberRecord(TEXT_INT, value < 0, value, 0n, 0);
  }
  FLOAT64_VIEW.setFloat64(0, value);
  const bits = FLOAT64_VIEW.getBigUint64(0);
  const isNegative = bits >> 63n === 1n;
  const biasedExponent = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  if (biasedExponent === 0x7ff) {
    return fraction === 0n
      ? getNumberRecord(TEXT_INF, isNegative, 0, 0n, 0)
      : getNumberRecord(TEXT_NAN, false, 0, 0n, 0);
  }
  const significand = biasedExponent === 0 ? fraction : fraction | (1n << 52n);
  const binary = significand.toString(2);
  const zeros = binary.length - binary.replace(/0+$/, "").length;
  return getNumberRecord(
    TEXT_FIN,
    isNegative,
    0,
    significand >> BigInt(zeros),
    Math.max(biasedExponent, 1) - 1075 + zeros,
  );
};

export const pathTo = (step: string | readonly Operand[]) =>
  typeof step === "string"
    ? store.add0(CODE_KINDS.FieldStep, INLINE_PLACEMENT, store.getTextId(step))
    : store.add(CODE_KINDS.IndexStep, INLINE_PLACEMENT, 0, toCodes(step));

export const except = (
  value: Operand,
  updates: readonly (readonly [readonly CodeNode[], Operand])[],
) => {
  const count = updates.length;
  const operands: number[] = [];
  operands.length = count + 1;
  operands[0] = toCode(value);
  for (let index = 0; index < count; index++) {
    const update = updates[index];
    const path = update[0];
    const updateVal = toCode(update[1]);
    operands[index + 1] =
      path.length === 1
        ? store.add2(CODE_KINDS.Update, INLINE_PLACEMENT, 0, path[0], updateVal)
        : store.add(CODE_KINDS.Update, INLINE_PLACEMENT, 0, [...path, updateVal]);
  }
  return count === 1
    ? store.add2(CODE_KINDS.Except, INLINE_PLACEMENT, 0, operands[0], operands[1])
    : store.add(CODE_KINDS.Except, INLINE_PLACEMENT, 0, operands);
};

export const exceptAt = () => store.add0(CODE_KINDS.ExceptAt, INLINE_PLACEMENT, 0);

export const caseOf = (arms: readonly (readonly [Operand, Operand])[], other?: Operand) => {
  const armCount = arms.length;
  const hasOther = other !== undefined;
  const operands: number[] = [];
  operands.length = armCount * 2 + (hasOther ? 1 : 0);
  for (let index = 0; index < armCount; index++) {
    operands[index * 2] = toCode(arms[index][0]);
    operands[index * 2 + 1] = toCode(arms[index][1]);
  }
  if (hasOther) operands[armCount * 2] = toCode(other);
  return store.add(CODE_KINDS.Case, INLINE_PLACEMENT, hasOther ? 1 : 0, operands);
};

export const exists = (bounds: readonly CodeNode[], body: Operand) =>
  bounds.length === 1
    ? store.add2(CODE_KINDS.Exists, INLINE_PLACEMENT, 0, bounds[0], toCode(body))
    : store.add(CODE_KINDS.Exists, INLINE_PLACEMENT, 0, [...bounds, toCode(body)]);

export const addUniqueTextId = (text: string) => store.addUniqueTextId(text);

export const defineOperator0Id = (nameId: number, body: Operand) =>
  store.add1(CODE_KINDS.Definition, INLINE_PLACEMENT, nameId, toCode(body));

export const defineOperator2Ids = (
  nameId: number,
  firstParamId: number,
  secondParamId: number,
  body: Operand,
) =>
  store.add3(
    CODE_KINDS.Definition,
    INLINE_PLACEMENT,
    nameId,
    store.add0(CODE_KINDS.Parameter, INLINE_PLACEMENT, firstParamId),
    store.add0(CODE_KINDS.Parameter, INLINE_PLACEMENT, secondParamId),
    toCode(body),
  );

export const defineOperator = (name: string, params: readonly string[], body: Operand) => {
  const count = params.length;
  const nameId = store.getTextId(name);
  const bodyCode = toCode(body);
  if (count === 0) return store.add1(CODE_KINDS.Definition, INLINE_PLACEMENT, nameId, bodyCode);
  if (count === 1) {
    return store.add2(
      CODE_KINDS.Definition,
      INLINE_PLACEMENT,
      nameId,
      store.add0(CODE_KINDS.Parameter, INLINE_PLACEMENT, store.getTextId(params[0])),
      bodyCode,
    );
  }
  if (count === 2) {
    return store.add3(
      CODE_KINDS.Definition,
      INLINE_PLACEMENT,
      nameId,
      store.add0(CODE_KINDS.Parameter, INLINE_PLACEMENT, store.getTextId(params[0])),
      store.add0(CODE_KINDS.Parameter, INLINE_PLACEMENT, store.getTextId(params[1])),
      bodyCode,
    );
  }
  const operands: number[] = [];
  operands.length = count + 1;
  for (let index = 0; index < count; index++) {
    operands[index] = store.add0(
      CODE_KINDS.Parameter,
      INLINE_PLACEMENT,
      store.getTextId(params[index]),
    );
  }
  operands[count] = bodyCode;
  return store.add(CODE_KINDS.Definition, INLINE_PLACEMENT, nameId, operands);
};

export const getDefinitionName = (definition: CodeNode) => store.getName(definition);

export const getDefinitionArity = (definition: CodeNode) => store.counts[definition] - 1;

const MOST_INDENT = 6;
const INDENTS = MOST_INDENT + 2;

export const getPlacementId = (
  indent: number,
  isParenthesized: boolean,
  innerIndent: number,
  blankIndent: number,
) =>
  (((indent + 1) * INDENTS + innerIndent + 1) * INDENTS + blankIndent + 1) * 2 +
  Number(isParenthesized);

export const PLACEMENT_COUNT = INDENTS ** 3 * 2;

export const getIndent = (id: number) => Math.floor(id / (2 * INDENTS * INDENTS)) - 1;
export const getInnerIndent = (id: number) => (Math.floor(id / (2 * INDENTS)) % INDENTS) - 1;
export const getBlankIndent = (id: number) => (Math.floor(id / 2) % INDENTS) - 1;
export const isParenthesizedId = (id: number) => id % 2 === 1;

const place = (
  node: CodeNode,
  placement: {
    indent?: number;
    isParenthesized?: boolean;
    innerIndent?: number;
    blankIndent?: number;
  },
) => {
  const current = store.placements[node];
  const indent = placement.indent ?? getIndent(current);
  const innerIndent = placement.innerIndent ?? getInnerIndent(current);
  const blankIndent = placement.blankIndent ?? getBlankIndent(current);
  if (Math.max(indent, innerIndent, blankIndent) > MOST_INDENT) {
    throw new TlaUnsupportedError(
      `tla-ts can't indent a program's code by more than ${MOST_INDENT} spaces`,
    );
  }
  const isParenthesized = placement.isParenthesized ?? isParenthesizedId(current);
  return store.place(node, getPlacementId(indent, isParenthesized, innerIndent, blankIndent));
};

export const afterBlankLine = (operand: Operand, blankIndent: number) =>
  place(toCode(operand), { blankIndent });

export const onLine = (node: CodeNode, indent: number) => place(node, { indent });

export const parenthesized = (operand: Operand) =>
  place(toCode(operand), { isParenthesized: true });

export const withInnerLines = (node: CodeNode, indent: number) =>
  place(node, { innerIndent: indent });

const CAPITALIZED = /\b[A-Z]\w*\b/g;

const isWordName = (text: string): boolean => {
  for (let index = 1; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (!(
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95
    )) {
      return false;
    }
  }
  return true;
};

const hasUpperAscii = (text: string): boolean => {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 65 && code <= 90) return true;
  }
  return false;
};

export const walkStoredCode = (
  codeStore: CodeStore,
  root: CodeNode,
  replace: (node: CodeNode) => CodeNode,
  visit?: (name: string, isInString: boolean, node?: CodeNode) => void,
) => {
  const texts = codeStore.texts;
  const hasVisit = visit !== undefined;
  const visitWords = (text: string, node?: CodeNode) => {
    if (visit === undefined) return;
    const first = text.charCodeAt(0);
    if (first >= 65 && first <= 90 && isWordName(text)) visit(text, false, node);
    else if (first === 34 || first === 92 || (first >= 65 && first <= 90)) {
      for (const match of text.matchAll(CAPITALIZED)) visit(match[0], first === 34);
    }
  };
  const slots: number[] = [];
  const nodes: CodeNode[] = [];
  let depth = 0;
  const walkAt = (slot: number) => {
    const base = depth;
    for (let tail = slot; tail >= 0;) {
      const node = replace(codeStore.operands[tail]);
      slots[depth] = tail;
      nodes[depth] = node;
      depth++;
      tail = walkOperands(node);
    }
    const operands = codeStore.operands;
    for (let index = depth - 1; index >= base; index--) {
      operands[slots[index]] = nodes[index];
    }
    depth = base;
  };
  const walkRun = (start: number, end: number) => {
    for (let slot = start; slot < end; slot++) walkAt(slot);
  };
  const walkBound = (bound: number) => {
    if (hasVisit) visitWords(texts[codeStore.names[bound]]);
    walkAt(codeStore.firsts[bound]);
  };
  const walkOperands = (node: CodeNode): number => {
    const first = codeStore.firsts[node];
    const count = codeStore.counts[node];
    switch (codeStore.kinds[node]) {
      case CODE_KINDS.String:
        if (hasVisit) {
          const text = texts[codeStore.names[node]];
          if (hasUpperAscii(text)) visitWords(formatString(text));
        }
        break;
      case CODE_KINDS.Identifier:
        if (hasVisit) visitWords(texts[codeStore.names[node]], node);
        break;
      case CODE_KINDS.Apply: {
        const name = texts[codeStore.names[node]];
        if (count === 2 && INFIX_OPERATORS.has(name)) {
          walkAt(first);
          if (hasVisit) visitWords(name, node);
          walkAt(first + 1);
        } else if (count === 1 && (name === "-." || name === "~")) walkAt(first);
        else {
          if (hasVisit) visitWords(name, node);
          walkRun(first, first + count);
        }
        break;
      }
      case CODE_KINDS.If:
        if (visit !== undefined) visit("IF", false);
        walkAt(first);
        if (visit !== undefined) visit("THEN", false);
        walkAt(first + 1);
        if (visit !== undefined) visit("ELSE", false);
        return first + 2;
      case CODE_KINDS.Case: {
        const hasOther = codeStore.names[node] === 1;
        if (visit !== undefined) visit("CASE", false);
        walkRun(first, first + count - (hasOther ? 1 : 0));
        if (hasOther) {
          if (visit !== undefined) visit("OTHER", false);
          walkAt(first + count - 1);
        }
        break;
      }
      case CODE_KINDS.Let:
        if (visit !== undefined) visit("LET", false);
        for (let slot = first; slot < first + count - 1; slot++) {
          const definition = codeStore.operands[slot];
          const definitionFirst = codeStore.firsts[definition];
          const params = codeStore.counts[definition] - 1;
          if (hasVisit) {
            visitWords(texts[codeStore.names[definition]]);
            for (let param = 0; param < params; param++) {
              visitWords(texts[codeStore.names[codeStore.operands[definitionFirst + param]]]);
            }
          }
          walkAt(definitionFirst + params);
        }
        if (visit !== undefined) visit("IN", false);
        return first + count - 1;
      case CODE_KINDS.Tuple:
      case CODE_KINDS.SetEnumeration:
      case CODE_KINDS.FunctionApplication:
        walkRun(first, first + count);
        break;
      case CODE_KINDS.Record:
        for (let slot = first; slot < first + count; slot++) {
          const field = codeStore.operands[slot];
          if (hasVisit) visitWords(texts[codeStore.names[field]]);
          walkAt(codeStore.firsts[field]);
        }
        break;
      case CODE_KINDS.Except:
        walkAt(first);
        if (visit !== undefined) visit("EXCEPT", false);
        for (let slot = first + 1; slot < first + count; slot++) {
          const update = codeStore.operands[slot];
          const updateFirst = codeStore.firsts[update];
          const steps = codeStore.counts[update] - 1;
          for (let index = updateFirst; index < updateFirst + steps; index++) {
            const step = codeStore.operands[index];
            if (codeStore.kinds[step] === CODE_KINDS.FieldStep) {
              if (hasVisit) visitWords(texts[codeStore.names[step]]);
            } else walkRun(codeStore.firsts[step], codeStore.firsts[step] + codeStore.counts[step]);
          }
          walkAt(updateFirst + steps);
        }
        break;
      case CODE_KINDS.FieldAccess:
        walkAt(first);
        if (hasVisit) visitWords(texts[codeStore.names[node]]);
        break;
      case CODE_KINDS.FunctionConstruction:
        for (let slot = first; slot < first + count - 1; slot++)
          walkBound(codeStore.operands[slot]);
        walkAt(first + count - 1);
        break;
      case CODE_KINDS.Exists:
        if (visit !== undefined) visit("E", false);
        for (let slot = first; slot < first + count - 1; slot++)
          walkBound(codeStore.operands[slot]);
        walkAt(first + count - 1);
        break;
    }
    return -1;
  };
  const node = replace(root);
  const tail = walkOperands(node);
  if (tail >= 0) walkAt(tail);
  return node;
};

export const PLACEMENT_OVERHEAD = new Uint16Array(PLACEMENT_COUNT);
export const PLACEMENT_INNER_GAP = new Uint16Array(PLACEMENT_COUNT);
for (let id = 0; id < PLACEMENT_COUNT; id++) {
  const indent = getIndent(id);
  const inner = getInnerIndent(id);
  const blank = getBlankIndent(id);
  const isParen = isParenthesizedId(id);
  PLACEMENT_OVERHEAD[id] =
    (blank >= 0 ? blank + 1 : 0) + (indent >= 0 ? indent + 1 : isParen ? 1 : 0) + (isParen ? 2 : 0);
  PLACEMENT_INNER_GAP[id] = inner >= 0 ? inner + 1 : 1;
}

export interface FastCollectContext {
  textFlags: Uint8Array;
  seenReadEpoch: Int32Array;
  ensureTextTables: (id: number) => void;
  epoch: number;
  currentNames: string[] | undefined;
  readBuf: Int32Array;
  readCount: number;
  growReadBuf: () => Int32Array;
  collectedList: string[] | undefined;
  seenGlobalStrings: Set<string>;
  onTextWord: (name: string, isInString: boolean) => void;
  renameIds: Int32Array | undefined;
  lengthUpperBound: number;
}

const extractCapitalizedWords = (text: string): readonly string[] => {
  let hasUpper = false;
  let hasEscape = false;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code >= 65 && code <= 90) hasUpper = true;
    else if (
      code === 34 ||
      code === 92 ||
      code === 10 ||
      code === 13 ||
      code === 9 ||
      code === 12
    ) {
      hasEscape = true;
    }
  }
  if (!hasUpper) return EMPTY_WORDS;
  const source = hasEscape ? formatString(text) : text;
  const srcLen = source.length;
  let matches: string[] | undefined;
  let prevWord = false;
  let i = 0;
  while (i < srcLen) {
    const code = source.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      if (!prevWord) {
        const start = i;
        i++;
        while (i < srcLen) {
          const ch = source.charCodeAt(i);
          if (
            (ch >= 65 && ch <= 90) ||
            (ch >= 97 && ch <= 122) ||
            (ch >= 48 && ch <= 57) ||
            ch === 95
          ) {
            i++;
          } else {
            break;
          }
        }
        matches ??= [];
        matches.push(source.slice(start, i));
        prevWord = false;
        continue;
      }
      prevWord = true;
    } else {
      prevWord = (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95;
    }
    i++;
  }
  return matches ?? EMPTY_WORDS;
};

export interface StoredWalker {
  walkReplace: (definition: CodeNode, replace: (node: CodeNode) => CodeNode) => void;
  walkFoldAndShape: (
    definition: CodeNode,
    hookTextIds: Int32Array,
    nTextId: number,
    svTextId: number,
    mergedIds: Int32Array | undefined,
    shapes: StoredShapes,
    sequenceNodes: CodeNode[],
  ) => void;
  walkCollect: (
    definition: CodeNode,
    replace: ((node: CodeNode) => CodeNode) | undefined,
    onTextId: (textId: number) => void,
    onTextWord: (name: string, isInString: boolean) => void,
    dedupeKeywords?: boolean,
    renameIds?: Int32Array,
  ) => void;
  walkCollectFast: (definition: CodeNode, context: FastCollectContext) => void;
}

const EMPTY_WORDS: readonly string[] = [];

export const createStoredWalker = (codeStore: CodeStore): StoredWalker => {
  const initialCount = codeStore.texts.length;
  const textIsInfix = new Uint8Array(Math.max(256, initialCount));
  const initialTextIds = codeStore.textIds;
  for (const operator of INFIX_OPERATORS.keys()) {
    const id = initialTextIds.get(operator);
    if (id !== undefined && id < textIsInfix.length) textIsInfix[id] = 1;
  }
  const minusId = initialTextIds.get("-.") ?? -1;
  const tildeId = initialTextIds.get("~") ?? -1;
  let textWordKind = new Uint8Array(Math.max(256, initialCount));
  const textExtraWords: (readonly string[] | undefined)[] = [];
  const textStringWords: (readonly string[] | undefined)[] = [];
  let currentReplace: (node: CodeNode) => CodeNode = (node) => node;
  let currentCollectReplace: ((node: CodeNode) => CodeNode) | undefined;
  let currentRenameIds: Int32Array | undefined;
  let currentOnTextId: (textId: number) => void = () => undefined;
  let currentOnTextWord: (name: string, isInString: boolean) => void = () => undefined;
  let isDeduplicatingKeywords = false;
  let seenKeywords = 0;
  let cOperands = codeStore.operands;
  let cFirsts = codeStore.firsts;
  let cCounts = codeStore.counts;
  let cKinds = codeStore.kinds;
  let cPlacements = codeStore.placements;
  let cNames = codeStore.names;
  let cTexts = codeStore.texts;
  let cTextLengths = new Int32Array(0);

  const ensureTextLengths = () => {
    const count = cTexts.length;
    if (cTextLengths.length >= count) return;
    const grown = new Int32Array(Math.max(count, cTextLengths.length * 2, 256));
    grown.set(cTextLengths);
    for (let index = cTextLengths.length; index < count; index++) {
      grown[index] = cTexts[index].length;
    }
    cTextLengths = grown;
  };

  const analyzeWord = (id: number): number => {
    const count = codeStore.texts.length;
    if (id >= textWordKind.length) {
      const next = new Uint8Array(Math.max(count, textWordKind.length * 2, 256));
      next.set(textWordKind);
      textWordKind = next;
    }
    const text = codeStore.texts[id];
    const first = text.charCodeAt(0);
    if (first >= 65 && first <= 90 && isWordName(text)) {
      textWordKind[id] = 2;
      return 2;
    }
    if (first === 34 || first === 92 || (first >= 65 && first <= 90)) {
      const matches: string[] = [];
      for (const match of text.matchAll(CAPITALIZED)) matches.push(match[0]);
      if (matches.length > 0) {
        const kind = first === 34 ? 4 : 3;
        textWordKind[id] = kind;
        if (id >= textExtraWords.length) textExtraWords.length = count;
        textExtraWords[id] = matches;
        return kind;
      }
    }
    textWordKind[id] = 1;
    return 1;
  };

  const emitKeyword = (bit: number, word: string) => {
    if (isDeduplicatingKeywords) {
      if ((seenKeywords & bit) !== 0) return;
      seenKeywords |= bit;
    }
    currentOnTextWord(word, false);
  };

  const visitId = (textId: number) => {
    let kind = textId < textWordKind.length ? textWordKind[textId] : 0;
    if (kind === 0) kind = analyzeWord(textId);
    if (kind === 1) return;
    if (kind === 2) {
      currentOnTextId(textId);
      return;
    }
    const words = textExtraWords[textId];
    if (words === undefined) return;
    const isInString = kind === 4;
    for (let index = 0; index < words.length; index++) currentOnTextWord(words[index], isInString);
  };

  const walkReplaceAt = (slot: number) => {
    const replaceFn = currentReplace;
    for (let tail = slot; tail >= 0;) {
      const orig = codeStore.operands[tail];
      const node = replaceFn(orig);
      if (node !== orig) codeStore.operands[tail] = node;
      const first = codeStore.firsts[node];
      const count = codeStore.counts[node];
      const kind = codeStore.kinds[node];
      switch (kind) {
        case CODE_KINDS.Apply: {
          const nameId = codeStore.names[node];
          if (count === 2 && nameId < textIsInfix.length && textIsInfix[nameId] === 1) {
            walkReplaceAt(first);
            tail = first + 1;
          } else if (count === 1 && (nameId === minusId || nameId === tildeId)) {
            tail = first;
          } else {
            for (let index = first; index < first + count; index++) walkReplaceAt(index);
            tail = -1;
          }
          break;
        }
        case CODE_KINDS.If:
          walkReplaceAt(first);
          walkReplaceAt(first + 1);
          tail = first + 2;
          break;
        case CODE_KINDS.Case: {
          const hasOther = codeStore.names[node] === 1;
          const end = first + count - (hasOther ? 1 : 0);
          for (let index = first; index < end; index++) walkReplaceAt(index);
          tail = hasOther ? first + count - 1 : -1;
          break;
        }
        case CODE_KINDS.Let:
          for (let index = first; index < first + count - 1; index++) {
            const inner = codeStore.operands[index];
            walkReplaceAt(codeStore.firsts[inner] + codeStore.counts[inner] - 1);
          }
          tail = first + count - 1;
          break;
        case CODE_KINDS.Tuple:
        case CODE_KINDS.SetEnumeration:
        case CODE_KINDS.FunctionApplication:
          for (let index = first; index < first + count; index++) walkReplaceAt(index);
          tail = -1;
          break;
        case CODE_KINDS.Record:
          for (let index = first; index < first + count; index++) {
            walkReplaceAt(codeStore.firsts[codeStore.operands[index]]);
          }
          tail = -1;
          break;
        case CODE_KINDS.Except:
          walkReplaceAt(first);
          for (let index = first + 1; index < first + count; index++) {
            const update = codeStore.operands[index];
            const updateFirst = codeStore.firsts[update];
            const steps = codeStore.counts[update] - 1;
            for (let stepIndex = updateFirst; stepIndex < updateFirst + steps; stepIndex++) {
              const step = codeStore.operands[stepIndex];
              if (codeStore.kinds[step] !== CODE_KINDS.FieldStep) {
                const stepFirst = codeStore.firsts[step];
                const stepEnd = stepFirst + codeStore.counts[step];
                for (let argument = stepFirst; argument < stepEnd; argument++) {
                  walkReplaceAt(argument);
                }
              }
            }
            walkReplaceAt(updateFirst + steps);
          }
          tail = -1;
          break;
        case CODE_KINDS.FieldAccess:
          tail = first;
          break;
        case CODE_KINDS.FunctionConstruction:
        case CODE_KINDS.Exists:
          for (let index = first; index < first + count - 1; index++) {
            walkReplaceAt(codeStore.firsts[codeStore.operands[index]]);
          }
          tail = first + count - 1;
          break;
        default:
          tail = -1;
          break;
      }
    }
  };

  const walkCollectAt = (slot: number) => {
    const replaceFn = currentCollectReplace;
    const renameIds = currentRenameIds;
    const renameLength = renameIds === undefined ? 0 : renameIds.length;
    for (let tail = slot; tail >= 0;) {
      let node = cOperands[tail];
      if (replaceFn !== undefined) {
        const replaced = replaceFn(node);
        if (replaced !== node) {
          cOperands[tail] = replaced;
          node = replaced;
        }
      }
      const first = cFirsts[node];
      const count = cCounts[node];
      const kind = cKinds[node];
      switch (kind) {
        case CODE_KINDS.String: {
          const nameId = cNames[node];
          if (nameId >= textStringWords.length) textStringWords.length = cTexts.length;
          let words = textStringWords[nameId];
          if (words === undefined) {
            words = extractCapitalizedWords(cTexts[nameId]);
            textStringWords[nameId] = words;
          }
          for (let index = 0; index < words.length; index++) currentOnTextWord(words[index], true);
          tail = -1;
          break;
        }
        case CODE_KINDS.Identifier: {
          let nameId = cNames[node];
          if (renameIds !== undefined && nameId < renameLength) {
            const mapped = renameIds[nameId];
            if (mapped >= 0) {
              nameId = mapped;
              cNames[node] = mapped;
            }
          }
          visitId(nameId);
          tail = -1;
          break;
        }
        case CODE_KINDS.Apply: {
          let nameId = cNames[node];
          if (renameIds !== undefined && nameId < renameLength) {
            const mapped = renameIds[nameId];
            if (mapped >= 0) {
              nameId = mapped;
              cNames[node] = mapped;
            }
          }
          if (count === 2 && nameId < textIsInfix.length && textIsInfix[nameId] === 1) {
            walkCollectAt(first);
            visitId(nameId);
            tail = first + 1;
          } else if (count === 1 && (nameId === minusId || nameId === tildeId)) {
            tail = first;
          } else {
            visitId(nameId);
            for (let index = first; index < first + count; index++) walkCollectAt(index);
            tail = -1;
          }
          break;
        }
        case CODE_KINDS.If:
          emitKeyword(1, "IF");
          walkCollectAt(first);
          emitKeyword(2, "THEN");
          walkCollectAt(first + 1);
          emitKeyword(4, "ELSE");
          tail = first + 2;
          break;
        case CODE_KINDS.Case: {
          const hasOther = cNames[node] === 1;
          emitKeyword(8, "CASE");
          const end = first + count - (hasOther ? 1 : 0);
          for (let index = first; index < end; index++) walkCollectAt(index);
          if (hasOther) {
            emitKeyword(16, "OTHER");
            tail = first + count - 1;
          } else tail = -1;
          break;
        }
        case CODE_KINDS.Let:
          emitKeyword(32, "LET");
          for (let index = first; index < first + count - 1; index++) {
            const inner = cOperands[index];
            const innerFirst = cFirsts[inner];
            const params = cCounts[inner] - 1;
            visitId(cNames[inner]);
            for (let param = 0; param < params; param++) {
              visitId(cNames[cOperands[innerFirst + param]]);
            }
            walkCollectAt(innerFirst + params);
          }
          emitKeyword(64, "IN");
          tail = first + count - 1;
          break;
        case CODE_KINDS.Tuple:
        case CODE_KINDS.SetEnumeration:
        case CODE_KINDS.FunctionApplication:
          for (let index = first; index < first + count; index++) walkCollectAt(index);
          tail = -1;
          break;
        case CODE_KINDS.Record:
          for (let index = first; index < first + count; index++) {
            const field = cOperands[index];
            visitId(cNames[field]);
            walkCollectAt(cFirsts[field]);
          }
          tail = -1;
          break;
        case CODE_KINDS.Except:
          walkCollectAt(first);
          emitKeyword(128, "EXCEPT");
          for (let index = first + 1; index < first + count; index++) {
            const update = cOperands[index];
            const updateFirst = cFirsts[update];
            const steps = cCounts[update] - 1;
            for (let stepIndex = updateFirst; stepIndex < updateFirst + steps; stepIndex++) {
              const step = cOperands[stepIndex];
              if (cKinds[step] === CODE_KINDS.FieldStep) {
                visitId(cNames[step]);
              } else {
                const stepFirst = cFirsts[step];
                const stepEnd = stepFirst + cCounts[step];
                for (let argument = stepFirst; argument < stepEnd; argument++) {
                  walkCollectAt(argument);
                }
              }
            }
            walkCollectAt(updateFirst + steps);
          }
          tail = -1;
          break;
        case CODE_KINDS.FieldAccess:
          walkCollectAt(first);
          visitId(cNames[node]);
          tail = -1;
          break;
        case CODE_KINDS.FunctionConstruction:
          for (let index = first; index < first + count - 1; index++) {
            const bound = cOperands[index];
            visitId(cNames[bound]);
            walkCollectAt(cFirsts[bound]);
          }
          tail = first + count - 1;
          break;
        case CODE_KINDS.Exists:
          emitKeyword(256, "E");
          for (let index = first; index < first + count - 1; index++) {
            const bound = cOperands[index];
            visitId(cNames[bound]);
            walkCollectAt(cFirsts[bound]);
          }
          tail = first + count - 1;
          break;
        default:
          tail = -1;
          break;
      }
    }
  };

  const walkReplace = (definition: CodeNode, replace: (node: CodeNode) => CodeNode) => {
    currentReplace = replace;
    walkReplaceAt(codeStore.firsts[definition] + codeStore.counts[definition] - 1);
  };

  let fsStack = new Int32Array(256);

  const growFsStack = (needed: number) => {
    let nextCap = fsStack.length;
    while (nextCap < needed) nextCap *= 2;
    const grown = new Int32Array(nextCap);
    grown.set(fsStack);
    fsStack = grown;
    return grown;
  };

  const walkFoldAndShape = (
    definition: CodeNode,
    hookTextIds: Int32Array,
    nTextId: number,
    svTextId: number,
    mergedIds: Int32Array | undefined,
    shapes: StoredShapes,
    sequenceNodes: CodeNode[],
  ) => {
    let kinds = codeStore.kinds;
    let placements = codeStore.placements;
    let names = codeStore.names;
    let firsts = codeStore.firsts;
    let counts = codeStore.counts;
    let operands = codeStore.operands;
    const hookLen = hookTextIds.length;
    const mergedLen = mergedIds === undefined ? 0 : mergedIds.length;
    let shapeItems = shapes.items;
    let shapeCap = shapeItems.length;
    let shapeLen = shapes.length;
    let shapeHash = shapes.hash;
    let stack = fsStack;
    let stackCap = stack.length;
    let sp = 0;

    for (let tail = firsts[definition] + counts[definition] - 1; tail >= 0;) {
      let node = operands[tail];
      let kind = kinds[node];
      let first = firsts[node];
      let count = counts[node];
      if (kind === CODE_KINDS.Apply) {
        let nameId = names[node];
        if (count === 1 && (nameId === nTextId || nameId === svTextId)) {
          const literal = operands[first];
          if (kinds[literal] === CODE_KINDS.String) {
            const units = codeUnitsId(names[literal]);
            const folded = nameId === nTextId ? units : applyStatic1(TEXT_STR, units);
            kinds = codeStore.kinds;
            placements = codeStore.placements;
            names = codeStore.names;
            firsts = codeStore.firsts;
            counts = codeStore.counts;
            operands = codeStore.operands;
            operands[tail] = folded;
            node = folded;
            kind = kinds[node];
            first = firsts[node];
            count = counts[node];
          }
        }
        if (kind === CODE_KINDS.Apply) {
          nameId = names[node];
          if (nameId < hookLen) {
            const mapped = hookTextIds[nameId];
            if (mapped >= 0) {
              nameId = mapped;
              names[node] = mapped;
            }
          }
          if (mergedIds !== undefined && nameId < mergedLen) {
            const mapped = mergedIds[nameId];
            if (mapped >= 0) {
              nameId = mapped;
              names[node] = mapped;
            }
          }
          if (shapeLen + 3 > shapeCap) {
            shapes.length = shapeLen;
            shapes.ensure(shapeLen + 3);
            shapeItems = shapes.items;
            shapeCap = shapeItems.length;
          }
          const tag = kind | (placements[node] << 8);
          shapeItems[shapeLen] = tag;
          shapeItems[shapeLen + 1] = nameId;
          shapeItems[shapeLen + 2] = count;
          shapeLen += 3;
          let hash = Math.imul(shapeHash ^ tag, 0x01000193);
          hash = Math.imul(hash ^ nameId, 0x01000193);
          shapeHash = Math.imul(hash ^ count, 0x01000193);
          if (count === 1) {
            tail = first;
          } else if (count > 1) {
            const extra = count - 1;
            if (sp + extra > stackCap) {
              stack = growFsStack(sp + extra);
              stackCap = stack.length;
            }
            for (let index = first + extra; index > first; index--) stack[sp++] = index;
            tail = first;
          } else {
            tail = sp > 0 ? stack[--sp] : -1;
          }
          continue;
        }
      } else if (kind === CODE_KINDS.Identifier) {
        let nameId = names[node];
        if (nameId < hookLen) {
          const mapped = hookTextIds[nameId];
          if (mapped >= 0) {
            nameId = mapped;
            names[node] = mapped;
          }
        }
        if (mergedIds !== undefined && nameId < mergedLen) {
          const mapped = mergedIds[nameId];
          if (mapped >= 0) {
            nameId = mapped;
            names[node] = mapped;
          }
        }
        if (shapeLen + 2 > shapeCap) {
          shapes.length = shapeLen;
          shapes.ensure(shapeLen + 2);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
        }
        const tag = kind | (placements[node] << 8);
        shapeItems[shapeLen] = tag;
        shapeItems[shapeLen + 1] = nameId;
        shapeLen += 2;
        shapeHash = Math.imul(Math.imul(shapeHash ^ tag, 0x01000193) ^ nameId, 0x01000193);
        tail = sp > 0 ? stack[--sp] : -1;
        continue;
      }
      switch (kind) {
        case CODE_KINDS.Number:
        case CODE_KINDS.String: {
          const nameId = names[node];
          if (shapeLen + 2 > shapeCap) {
            shapes.length = shapeLen;
            shapes.ensure(shapeLen + 2);
            shapeItems = shapes.items;
            shapeCap = shapeItems.length;
          }
          const tag = kind | (placements[node] << 8);
          shapeItems[shapeLen] = tag;
          shapeItems[shapeLen + 1] = nameId;
          shapeLen += 2;
          shapeHash = Math.imul(Math.imul(shapeHash ^ tag, 0x01000193) ^ nameId, 0x01000193);
          tail = sp > 0 ? stack[--sp] : -1;
          break;
        }
        case CODE_KINDS.Units: {
          const nameId = names[node];
          if (shapeLen + 2 > shapeCap) {
            shapes.length = shapeLen;
            shapes.ensure(shapeLen + 2);
            shapeItems = shapes.items;
            shapeCap = shapeItems.length;
          }
          const tag = kind | (placements[node] << 8);
          shapeItems[shapeLen] = tag;
          shapeItems[shapeLen + 1] = nameId;
          shapeLen += 2;
          shapeHash = Math.imul(Math.imul(shapeHash ^ tag, 0x01000193) ^ nameId, 0x01000193);
          sequenceNodes.push(node);
          tail = sp > 0 ? stack[--sp] : -1;
          break;
        }
        case CODE_KINDS.FieldAccess: {
          const nameId = names[node];
          if (shapeLen + 2 > shapeCap) {
            shapes.length = shapeLen;
            shapes.ensure(shapeLen + 2);
            shapeItems = shapes.items;
            shapeCap = shapeItems.length;
          }
          const tag = kind | (placements[node] << 8);
          shapeItems[shapeLen] = tag;
          shapeItems[shapeLen + 1] = nameId;
          shapeLen += 2;
          shapeHash = Math.imul(Math.imul(shapeHash ^ tag, 0x01000193) ^ nameId, 0x01000193);
          tail = first;
          break;
        }
        case CODE_KINDS.If: {
          if (shapeLen + 1 > shapeCap) {
            shapes.length = shapeLen;
            shapes.ensure(shapeLen + 1);
            shapeItems = shapes.items;
            shapeCap = shapeItems.length;
          }
          const tag = kind | (placements[node] << 8);
          shapeItems[shapeLen++] = tag;
          shapeHash = Math.imul(shapeHash ^ tag, 0x01000193);
          if (sp + 2 > stackCap) {
            stack = growFsStack(sp + 2);
            stackCap = stack.length;
          }
          stack[sp++] = first + 2;
          stack[sp++] = first + 1;
          tail = first;
          break;
        }
        case CODE_KINDS.Let: {
          shapes.length = shapeLen;
          shapes.hash = shapeHash;
          shapes.addNode(codeStore, node);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
          shapeLen = shapes.length;
          shapeHash = shapes.hash;
          if (sp + count > stackCap) {
            stack = growFsStack(sp + count);
            stackCap = stack.length;
          }
          stack[sp++] = first + count - 1;
          for (let index = first + count - 2; index >= first; index--) {
            const inner = operands[index];
            stack[sp++] = firsts[inner] + counts[inner] - 1;
          }
          tail = stack[--sp];
          break;
        }
        case CODE_KINDS.Tuple: {
          if (shapeLen + 2 > shapeCap) {
            shapes.length = shapeLen;
            shapes.ensure(shapeLen + 2);
            shapeItems = shapes.items;
            shapeCap = shapeItems.length;
          }
          const tag = kind | (placements[node] << 8);
          shapeItems[shapeLen] = tag;
          shapeItems[shapeLen + 1] = count;
          shapeLen += 2;
          shapeHash = Math.imul(Math.imul(shapeHash ^ tag, 0x01000193) ^ count, 0x01000193);
          if (count > 0) {
            let isAllNumbers = true;
            for (let index = first; index < first + count; index++) {
              if (kinds[operands[index]] !== CODE_KINDS.Number) {
                isAllNumbers = false;
                break;
              }
            }
            if (isAllNumbers) sequenceNodes.push(node);
            if (count === 1) {
              tail = first;
            } else {
              const extra = count - 1;
              if (sp + extra > stackCap) {
                stack = growFsStack(sp + extra);
                stackCap = stack.length;
              }
              for (let index = first + extra; index > first; index--) stack[sp++] = index;
              tail = first;
            }
          } else {
            tail = sp > 0 ? stack[--sp] : -1;
          }
          break;
        }
        case CODE_KINDS.SetEnumeration:
        case CODE_KINDS.FunctionApplication:
        case CODE_KINDS.Case: {
          shapes.length = shapeLen;
          shapes.hash = shapeHash;
          shapes.addNode(codeStore, node);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
          shapeLen = shapes.length;
          shapeHash = shapes.hash;
          if (count > 0) {
            if (count === 1) {
              tail = first;
            } else {
              const extra = count - 1;
              if (sp + extra > stackCap) {
                stack = growFsStack(sp + extra);
                stackCap = stack.length;
              }
              for (let index = first + extra; index > first; index--) stack[sp++] = index;
              tail = first;
            }
          } else {
            tail = sp > 0 ? stack[--sp] : -1;
          }
          break;
        }
        case CODE_KINDS.Record: {
          shapes.length = shapeLen;
          shapes.hash = shapeHash;
          shapes.addNode(codeStore, node);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
          shapeLen = shapes.length;
          shapeHash = shapes.hash;
          if (count > 0) {
            const extra = count - 1;
            if (extra > 0) {
              if (sp + extra > stackCap) {
                stack = growFsStack(sp + extra);
                stackCap = stack.length;
              }
              for (let index = first + extra; index > first; index--) {
                stack[sp++] = firsts[operands[index]];
              }
            }
            tail = firsts[operands[first]];
          } else {
            tail = sp > 0 ? stack[--sp] : -1;
          }
          break;
        }
        case CODE_KINDS.Except: {
          shapes.length = shapeLen;
          shapes.hash = shapeHash;
          shapes.addNode(codeStore, node);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
          shapeLen = shapes.length;
          shapeHash = shapes.hash;
          for (let index = first + count - 1; index > first; index--) {
            const update = operands[index];
            const updateFirst = firsts[update];
            const steps = counts[update] - 1;
            if (sp + 1 > stackCap) {
              stack = growFsStack(sp + 1);
              stackCap = stack.length;
            }
            stack[sp++] = updateFirst + steps;
            for (let stepIndex = updateFirst + steps - 1; stepIndex >= updateFirst; stepIndex--) {
              const step = operands[stepIndex];
              if (kinds[step] !== CODE_KINDS.FieldStep) {
                const stepFirst = firsts[step];
                const stepCount = counts[step];
                if (sp + stepCount > stackCap) {
                  stack = growFsStack(sp + stepCount);
                  stackCap = stack.length;
                }
                for (let argument = stepFirst + stepCount - 1; argument >= stepFirst; argument--) {
                  stack[sp++] = argument;
                }
              }
            }
          }
          tail = first;
          break;
        }
        case CODE_KINDS.FunctionConstruction:
        case CODE_KINDS.Exists: {
          shapes.length = shapeLen;
          shapes.hash = shapeHash;
          shapes.addNode(codeStore, node);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
          shapeLen = shapes.length;
          shapeHash = shapes.hash;
          if (sp + count > stackCap) {
            stack = growFsStack(sp + count);
            stackCap = stack.length;
          }
          stack[sp++] = first + count - 1;
          for (let index = first + count - 2; index >= first; index--) {
            stack[sp++] = firsts[operands[index]];
          }
          tail = stack[--sp];
          break;
        }
        default: {
          shapes.length = shapeLen;
          shapes.hash = shapeHash;
          shapes.addNode(codeStore, node);
          shapeItems = shapes.items;
          shapeCap = shapeItems.length;
          shapeLen = shapes.length;
          shapeHash = shapes.hash;
          tail = sp > 0 ? stack[--sp] : -1;
          break;
        }
      }
    }
    shapes.length = shapeLen;
    shapes.hash = shapeHash;
  };

  let fastCtx!: FastCollectContext;

  const visitFastId = (textId: number) => {
    let kind = textId < textWordKind.length ? textWordKind[textId] : 0;
    if (kind === 0) kind = analyzeWord(textId);
    if (kind === 1) return;
    if (kind === 2) {
      const context = fastCtx;
      if (textId >= context.textFlags.length) context.ensureTextTables(textId);
      const flags = context.textFlags[textId];
      if ((flags & 2) === 0) {
        context.textFlags[textId] = flags | 2;
        const text = cTexts[textId];
        if (context.currentNames !== undefined) context.currentNames.push(text);
        if (context.collectedList !== undefined) context.collectedList.push(text);
      }
      if ((flags & 1) !== 0 && context.seenReadEpoch[textId] !== context.epoch) {
        context.seenReadEpoch[textId] = context.epoch;
        let readBuf = context.readBuf;
        const readCount = context.readCount;
        if (readCount === readBuf.length) readBuf = context.growReadBuf();
        readBuf[readCount] = textId;
        context.readCount = readCount + 1;
      }
      return;
    }
    const words = textExtraWords[textId];
    if (words === undefined) return;
    const isInString = kind === 4;
    const onWord = fastCtx.onTextWord;
    for (let index = 0; index < words.length; index++) onWord(words[index], isInString);
  };

  const visitFastDefId = (textId: number) => {
    let kind = textId < textWordKind.length ? textWordKind[textId] : 0;
    if (kind === 0) kind = analyzeWord(textId);
    if (kind === 1) return;
    if (kind === 2) {
      const context = fastCtx;
      if (textId >= context.textFlags.length) context.ensureTextTables(textId);
      const flags = context.textFlags[textId];
      if ((flags & 2) === 0) {
        context.textFlags[textId] = flags | 2;
        const text = cTexts[textId];
        if (context.currentNames !== undefined) context.currentNames.push(text);
        if (context.collectedList !== undefined) context.collectedList.push(text);
      }
      return;
    }
    const words = textExtraWords[textId];
    if (words === undefined) return;
    const onWord = fastCtx.onTextWord;
    for (let index = 0; index < words.length; index++) onWord(words[index], true);
  };

  const emitFastKeyword = (bit: number, word: string) => {
    if ((seenKeywords & bit) !== 0) return;
    seenKeywords |= bit;
    fastCtx.onTextWord(word, false);
  };

  let collectStack = new Int32Array(256);
  const collectState = { upperBound: 0, sp: 0 };

  const growCollectStack = (sp: number, needed: number) => {
    let next = collectStack.length * 2;
    while (next < needed) next *= 2;
    const grown = new Int32Array(next);
    grown.set(collectStack.subarray(0, sp));
    collectStack = grown;
    return grown;
  };

  const drainCollectNonSlot = (initial: number, sp: number): number => {
    const stack = collectStack;
    let next = initial;
    for (;;) {
      if (next <= -1000) {
        visitFastId(-next - 1000);
      } else if (next === -1) {
        emitFastKeyword(2, "THEN");
      } else if (next === -2) {
        emitFastKeyword(4, "ELSE");
      } else if (next === -3) {
        emitFastKeyword(64, "IN");
      } else if (next === -4) {
        emitFastKeyword(16, "OTHER");
      } else if (next === -5) {
        emitFastKeyword(128, "EXCEPT");
      }
      if (sp === 0) {
        collectState.sp = 0;
        return -1;
      }
      next = stack[--sp];
      if (next >= 0) {
        collectState.sp = sp;
        return next;
      }
    }
  };

  const visitComplexCollect = (
    kind: number,
    node: number,
    placementId: number,
    first: number,
    count: number,
    textCount: number,
    context: FastCollectContext,
  ): number => {
    const operands = cOperands;
    const firsts = cFirsts;
    const counts = cCounts;
    const kinds = cKinds;
    const placements = cPlacements;
    const names = cNames;
    const texts = cTexts;
    const textLengths = cTextLengths;
    const wordKind = textWordKind;
    const textFlags = context.textFlags;
    let upperBound = collectState.upperBound;
    let sp = collectState.sp;
    let stack = collectStack;
    let stackCap = stack.length;
    let nextTail = -1;
    switch (kind) {
      case CODE_KINDS.String: {
        const nameId = names[node];
        upperBound += 3 + 2 * textLengths[nameId];
        if (nameId >= textStringWords.length) textStringWords.length = textCount;
        let words = textStringWords[nameId];
        if (words === undefined) {
          words = extractCapitalizedWords(texts[nameId]);
          textStringWords[nameId] = words;
        }
        if (words.length > 0) {
          const onWord = context.onTextWord;
          for (let index = 0; index < words.length; index++) onWord(words[index], true);
        }
        break;
      }
      case CODE_KINDS.Units:
        upperBound += 5 + 7 * textLengths[names[node]];
        break;
      case CODE_KINDS.ExceptAt:
        upperBound += 2;
        break;
      case CODE_KINDS.Let: {
        upperBound += 6 + PLACEMENT_INNER_GAP[placementId];
        emitFastKeyword(32, "LET");
        if (sp + 2 > stackCap) {
          stack = growCollectStack(sp, sp + 2);
          stackCap = stack.length;
        }
        stack[sp++] = first + count - 1;
        if ((seenKeywords & 64) === 0) stack[sp++] = -3;
        for (let index = first + count - 2; index >= first; index--) {
          const inner = operands[index];
          const innerPlacement = placements[inner];
          if (innerPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[innerPlacement];
          const innerFirst = firsts[inner];
          const params = counts[inner] - 1;
          const innerNameId = names[inner];
          upperBound += 4 + textLengths[innerNameId] + (params > 0 ? 2 * params : 0);
          if (sp + params + 2 > stackCap) {
            stack = growCollectStack(sp, sp + params + 2);
            stackCap = stack.length;
          }
          stack[sp++] = innerFirst + params;
          for (let param = params - 1; param >= 0; param--) {
            const paramNode = operands[innerFirst + param];
            const paramPlacement = placements[paramNode];
            if (paramPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[paramPlacement];
            const paramId = names[paramNode];
            upperBound += textLengths[paramId];
            const pwk = wordKind[paramId];
            if (pwk !== 1 && !(pwk === 2 && textFlags[paramId] === 2)) {
              stack[sp++] = -(paramId + 1000);
            }
          }
          const iwk = wordKind[innerNameId];
          if (iwk !== 1 && !(iwk === 2 && textFlags[innerNameId] === 2)) {
            stack[sp++] = -(innerNameId + 1000);
          }
        }
        break;
      }
      case CODE_KINDS.SetEnumeration:
        upperBound += 3 + (count > 1 ? count - 1 : 0);
        if (count > 1) {
          const extra = count - 1;
          if (sp + extra > stackCap) {
            stack = growCollectStack(sp, sp + extra);
            stackCap = stack.length;
          }
          for (let index = first + extra; index > first; index--) stack[sp++] = index;
          nextTail = first;
        } else if (count === 1) {
          nextTail = first;
        }
        break;
      case CODE_KINDS.FunctionApplication:
        upperBound += 2 + (count > 2 ? count - 2 : 0);
        if (count > 1) {
          const extra = count - 1;
          if (sp + extra > stackCap) {
            stack = growCollectStack(sp, sp + extra);
            stackCap = stack.length;
          }
          for (let index = first + extra; index > first; index--) stack[sp++] = index;
          nextTail = first;
        } else if (count === 1) {
          nextTail = first;
        }
        break;
      case CODE_KINDS.Record:
        upperBound += 3 + (count > 1 ? 2 * (count - 1) : 0);
        if (count > 0) {
          if (sp + count * 2 > stackCap) {
            stack = growCollectStack(sp, sp + count * 2);
            stackCap = stack.length;
          }
          for (let index = first + count - 1; index >= first; index--) {
            const field = operands[index];
            const fieldPlacement = placements[field];
            if (fieldPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[fieldPlacement];
            const fieldNameId = names[field];
            upperBound += 4 + textLengths[fieldNameId];
            stack[sp++] = firsts[field];
            const fwk = wordKind[fieldNameId];
            if (fwk !== 1 && !(fwk === 2 && textFlags[fieldNameId] === 2)) {
              stack[sp++] = -(fieldNameId + 1000);
            }
          }
        }
        break;
      case CODE_KINDS.Case: {
        const hasOther = names[node] === 1;
        const innerGap = PLACEMENT_INNER_GAP[placementId];
        const arms = (count - (hasOther ? 1 : 0)) / 2;
        upperBound +=
          5 +
          (arms > 0 ? (arms - 1) * (innerGap + 2) + arms * 3 : 0) +
          (hasOther ? innerGap + 11 : 0);
        emitFastKeyword(8, "CASE");
        if (sp + count + 1 > stackCap) {
          stack = growCollectStack(sp, sp + count + 1);
          stackCap = stack.length;
        }
        if (hasOther) {
          stack[sp++] = first + count - 1;
          if ((seenKeywords & 16) === 0) stack[sp++] = -4;
        }
        const end = first + count - (hasOther ? 1 : 0);
        for (let index = end - 1; index >= first; index--) stack[sp++] = index;
        break;
      }
      case CODE_KINDS.Except: {
        upperBound += 10;
        for (let index = first + count - 1; index > first; index--) {
          const update = operands[index];
          const updatePlacement = placements[update];
          if (updatePlacement !== 0) upperBound += PLACEMENT_OVERHEAD[updatePlacement];
          upperBound += 5;
          const updateFirst = firsts[update];
          const steps = counts[update] - 1;
          if (sp + 1 > stackCap) {
            stack = growCollectStack(sp, sp + 1);
            stackCap = stack.length;
          }
          stack[sp++] = updateFirst + steps;
          for (let stepIndex = updateFirst + steps - 1; stepIndex >= updateFirst; stepIndex--) {
            const step = operands[stepIndex];
            const stepPlacement = placements[step];
            if (stepPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[stepPlacement];
            if (kinds[step] === CODE_KINDS.FieldStep) {
              const stepNameId = names[step];
              upperBound += 1 + textLengths[stepNameId];
              const swk = wordKind[stepNameId];
              if (swk !== 1 && !(swk === 2 && textFlags[stepNameId] === 2)) {
                if (sp + 1 > stackCap) {
                  stack = growCollectStack(sp, sp + 1);
                  stackCap = stack.length;
                }
                stack[sp++] = -(stepNameId + 1000);
              }
            } else {
              const stepFirst = firsts[step];
              const stepCount = counts[step];
              upperBound += 2 + (stepCount > 1 ? stepCount - 1 : 0);
              if (sp + stepCount > stackCap) {
                stack = growCollectStack(sp, sp + stepCount);
                stackCap = stack.length;
              }
              for (let argument = stepFirst + stepCount - 1; argument >= stepFirst; argument--) {
                stack[sp++] = argument;
              }
            }
          }
        }
        if ((seenKeywords & 128) === 0) {
          if (sp + 1 > stackCap) {
            stack = growCollectStack(sp, sp + 1);
            stackCap = stack.length;
          }
          stack[sp++] = -5;
        }
        nextTail = first;
        break;
      }
      case CODE_KINDS.FunctionConstruction:
      case CODE_KINDS.Exists: {
        if (kind === CODE_KINDS.FunctionConstruction) {
          upperBound += 7 + (count > 2 ? count - 2 : 0);
        } else {
          upperBound += 5 + (count > 2 ? count - 2 : 0);
          emitFastKeyword(256, "E");
        }
        if (sp + count * 2 > stackCap) {
          stack = growCollectStack(sp, sp + count * 2);
          stackCap = stack.length;
        }
        stack[sp++] = first + count - 1;
        for (let index = first + count - 2; index >= first; index--) {
          const bound = operands[index];
          const boundPlacement = placements[bound];
          if (boundPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[boundPlacement];
          const boundNameId = names[bound];
          upperBound += 5 + textLengths[boundNameId];
          stack[sp++] = firsts[bound];
          const bwk = wordKind[boundNameId];
          if (bwk !== 1 && !(bwk === 2 && textFlags[boundNameId] === 2)) {
            stack[sp++] = -(boundNameId + 1000);
          }
        }
        break;
      }
      default:
        upperBound = Infinity;
        break;
    }
    collectState.upperBound = upperBound;
    collectState.sp = sp;
    return nextTail;
  };

  const walkCollectFast = (definition: CodeNode, context: FastCollectContext) => {
    const operands = (cOperands = codeStore.operands);
    const firsts = (cFirsts = codeStore.firsts);
    const counts = (cCounts = codeStore.counts);
    const kinds = (cKinds = codeStore.kinds);
    const placements = (cPlacements = codeStore.placements);
    const names = (cNames = codeStore.names);
    const texts = (cTexts = codeStore.texts);
    const textCount = texts.length;
    if (cTextLengths.length < textCount) ensureTextLengths();
    const textLengths = cTextLengths;
    if (textWordKind.length < textCount) {
      let nextLength = Math.max(256, textWordKind.length);
      while (nextLength < textCount) nextLength *= 2;
      const grown = new Uint8Array(nextLength);
      grown.set(textWordKind);
      textWordKind = grown;
    }
    const wordKind = textWordKind;
    if (textCount > context.textFlags.length) {
      context.ensureTextTables(textCount - 1);
    }
    const textFlags = context.textFlags;
    const renameIds = context.renameIds;
    const renameLength = renameIds === undefined ? 0 : renameIds.length;
    const infixLen = textIsInfix.length;
    fastCtx = context;
    let upperBound = context.lengthUpperBound + 1;
    const defPlacement = placements[definition];
    if (defPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[defPlacement];
    const defFirst = firsts[definition];
    const defParams = counts[definition] - 1;
    const defNameId = names[definition];
    upperBound += 4 + textLengths[defNameId] + (defParams > 0 ? 2 * defParams : 0);
    if (context.collectedList !== undefined) {
      visitFastDefId(defNameId);
    }
    for (let param = 0; param < defParams; param++) {
      const paramNode = operands[defFirst + param];
      const paramPlacement = placements[paramNode];
      if (paramPlacement !== 0) upperBound += PLACEMENT_OVERHEAD[paramPlacement];
      const paramId = names[paramNode];
      upperBound += textLengths[paramId];
      if (context.collectedList !== undefined) visitFastDefId(paramId);
    }
    let stack = collectStack;
    let stackCap = stack.length;
    let sp = 0;
    let tail = defFirst + defParams;
    for (;;) {
      const node = operands[tail];
      const placementId = placements[node];
      if (placementId !== 0) upperBound += PLACEMENT_OVERHEAD[placementId];
      const kind = kinds[node];
      if (kind === CODE_KINDS.Identifier) {
        let nameId = names[node];
        if (renameIds !== undefined && nameId < renameLength) {
          const mapped = renameIds[nameId];
          if (mapped >= 0) {
            nameId = mapped;
            names[node] = mapped;
          }
        }
        upperBound += 1 + textLengths[nameId];
        const wk = wordKind[nameId];
        if (wk !== 1 && !(wk === 2 && textFlags[nameId] === 2)) visitFastId(nameId);
        if (sp === 0) break;
        const next = stack[--sp];
        if (next >= 0) {
          tail = next;
          continue;
        }
        tail = drainCollectNonSlot(next, sp);
        sp = collectState.sp;
        if (tail < 0) break;
        continue;
      }
      if (kind === CODE_KINDS.Apply) {
        let nameId = names[node];
        if (renameIds !== undefined && nameId < renameLength) {
          const mapped = renameIds[nameId];
          if (mapped >= 0) {
            nameId = mapped;
            names[node] = mapped;
          }
        }
        const first = firsts[node];
        const count = counts[node];
        upperBound += 3 + textLengths[nameId] + (count > 1 ? count - 1 : 0);
        if (count === 1) {
          if (nameId !== minusId && nameId !== tildeId) {
            const wk = wordKind[nameId];
            if (wk !== 1 && !(wk === 2 && textFlags[nameId] === 2)) visitFastId(nameId);
          }
          tail = first;
          continue;
        }
        if (count === 2 && nameId < infixLen && textIsInfix[nameId] === 1) {
          const wk = wordKind[nameId];
          if (wk !== 1 && !(wk === 2 && textFlags[nameId] === 2)) {
            if (sp + 2 > stackCap) {
              stack = growCollectStack(sp, sp + 2);
              stackCap = stack.length;
            }
            stack[sp++] = first + 1;
            stack[sp++] = -(nameId + 1000);
          } else {
            if (sp + 1 > stackCap) {
              stack = growCollectStack(sp, sp + 1);
              stackCap = stack.length;
            }
            stack[sp++] = first + 1;
          }
          tail = first;
          continue;
        }
        const wk = wordKind[nameId];
        if (wk !== 1 && !(wk === 2 && textFlags[nameId] === 2)) visitFastId(nameId);
        if (count > 1) {
          const extra = count - 1;
          if (sp + extra > stackCap) {
            stack = growCollectStack(sp, sp + extra);
            stackCap = stack.length;
          }
          for (let index = first + extra; index > first; index--) stack[sp++] = index;
          tail = first;
          continue;
        }
        if (sp === 0) break;
        const next = stack[--sp];
        if (next >= 0) {
          tail = next;
          continue;
        }
        tail = drainCollectNonSlot(next, sp);
        sp = collectState.sp;
        if (tail < 0) break;
        continue;
      }
      if (kind === CODE_KINDS.Number) {
        upperBound += 1 + textLengths[names[node]];
        if (sp === 0) break;
        const next = stack[--sp];
        if (next >= 0) {
          tail = next;
          continue;
        }
        tail = drainCollectNonSlot(next, sp);
        sp = collectState.sp;
        if (tail < 0) break;
        continue;
      }
      const first = firsts[node];
      if (kind === CODE_KINDS.FieldAccess) {
        const fieldNameId = names[node];
        upperBound += 1 + textLengths[fieldNameId];
        const wk = wordKind[fieldNameId];
        if (wk !== 1 && !(wk === 2 && textFlags[fieldNameId] === 2)) {
          if (sp + 1 > stackCap) {
            stack = growCollectStack(sp, sp + 1);
            stackCap = stack.length;
          }
          stack[sp++] = -(fieldNameId + 1000);
        }
        tail = first;
        continue;
      }
      const count = counts[node];
      if (kind === CODE_KINDS.Tuple) {
        upperBound += 5 + (count > 1 ? count - 1 : 0);
        if (count > 1) {
          const extra = count - 1;
          if (sp + extra > stackCap) {
            stack = growCollectStack(sp, sp + extra);
            stackCap = stack.length;
          }
          for (let index = first + extra; index > first; index--) stack[sp++] = index;
          tail = first;
          continue;
        }
        if (count === 1) {
          tail = first;
          continue;
        }
      } else if (kind === CODE_KINDS.If) {
        upperBound += 13;
        emitFastKeyword(1, "IF");
        if (sp + 4 > stackCap) {
          stack = growCollectStack(sp, sp + 4);
          stackCap = stack.length;
        }
        stack[sp++] = first + 2;
        if ((seenKeywords & 4) === 0) stack[sp++] = -2;
        stack[sp++] = first + 1;
        if ((seenKeywords & 2) === 0) stack[sp++] = -1;
        tail = first;
        continue;
      } else {
        collectState.upperBound = upperBound;
        collectState.sp = sp;
        const nextTail = visitComplexCollect(
          kind,
          node,
          placementId,
          first,
          count,
          textCount,
          context,
        );
        upperBound = collectState.upperBound;
        sp = collectState.sp;
        stack = collectStack;
        stackCap = stack.length;
        if (nextTail >= 0) {
          tail = nextTail;
          continue;
        }
      }
      if (sp === 0) break;
      const next = stack[--sp];
      if (next >= 0) {
        tail = next;
        continue;
      }
      tail = drainCollectNonSlot(next, sp);
      sp = collectState.sp;
      if (tail < 0) break;
    }
    context.lengthUpperBound = upperBound;
  };

  const walkCollect = (
    definition: CodeNode,
    replace: ((node: CodeNode) => CodeNode) | undefined,
    onTextId: (textId: number) => void,
    onTextWord: (name: string, isInString: boolean) => void,
    shouldDedupeKeywords = false,
    renameIds?: Int32Array,
  ) => {
    cOperands = codeStore.operands;
    cFirsts = codeStore.firsts;
    cCounts = codeStore.counts;
    cKinds = codeStore.kinds;
    cNames = codeStore.names;
    cTexts = codeStore.texts;
    currentCollectReplace = replace;
    currentRenameIds = renameIds;
    currentOnTextId = onTextId;
    currentOnTextWord = onTextWord;
    isDeduplicatingKeywords = shouldDedupeKeywords;
    walkCollectAt(cFirsts[definition] + cCounts[definition] - 1);
  };

  return { walkReplace, walkFoldAndShape, walkCollect, walkCollectFast };
};

export class Shapes {
  items: Int32Array;
  length = 0;
  hash = 0x811c9dc5;

  constructor(initialCapacity = 1 << 16) {
    this.items = new Int32Array(initialCapacity);
  }

  beginShape() {
    this.hash = 0x811c9dc5;
  }

  ensure(needed: number) {
    if (needed > this.items.length) this.items = grow(this.items, needed, createInts);
  }

  add(item: number) {
    if (this.length === this.items.length)
      this.items = grow(this.items, this.length + 1, createInts);
    this.items[this.length] = item;
    this.length += 1;
    this.hash = Math.imul(this.hash ^ item, 0x01000193);
  }

  getHash(start: number) {
    let hash = 0x811c9dc5;
    const items = this.items;
    const end = this.length;
    for (let index = start; index < end; index++) {
      hash = Math.imul(hash ^ items[index], 0x01000193);
    }
    return hash;
  }

  isSame(start: number, end: number, otherStart: number, otherEnd: number) {
    const span = end - start;
    if (span !== otherEnd - otherStart) return false;
    const items = this.items;
    for (let index = 0; index < span; index++) {
      if (items[start + index] !== items[otherStart + index]) return false;
    }
    return true;
  }
}

export class StoredShapes extends Shapes {
  addHead(codeStore: CodeStore, definition: CodeNode) {
    const params = codeStore.counts[definition] - 1;
    const first = codeStore.firsts[definition];
    this.ensure(this.length + params + 2);
    const items = this.items;
    let out = this.length;
    let hash = this.hash;
    const placement = codeStore.placements[definition];
    items[out++] = placement;
    hash = Math.imul(hash ^ placement, 0x01000193);
    items[out++] = params;
    hash = Math.imul(hash ^ params, 0x01000193);
    const names = codeStore.names;
    const operands = codeStore.operands;
    for (let param = 0; param < params; param++) {
      const paramName = names[operands[first + param]];
      items[out++] = paramName;
      hash = Math.imul(hash ^ paramName, 0x01000193);
    }
    this.length = out;
    this.hash = hash;
  }

  addNode(codeStore: CodeStore, node: CodeNode) {
    const kind = codeStore.kinds[node];
    const first = codeStore.firsts[node];
    const count = codeStore.counts[node];
    this.ensure(this.length + 3);
    const items = this.items;
    let out = this.length;
    const tag = kind | (codeStore.placements[node] << 8);
    items[out++] = tag;
    let hash = Math.imul(this.hash ^ tag, 0x01000193);
    switch (kind) {
      case CODE_KINDS.Number:
      case CODE_KINDS.String:
      case CODE_KINDS.Identifier:
      case CODE_KINDS.FieldAccess:
      case CODE_KINDS.Units: {
        const nameId = codeStore.names[node];
        items[out++] = nameId;
        this.length = out;
        this.hash = Math.imul(hash ^ nameId, 0x01000193);
        return;
      }
      case CODE_KINDS.Apply: {
        const nameId = codeStore.names[node];
        items[out++] = nameId;
        items[out++] = count;
        this.length = out;
        hash = Math.imul(hash ^ nameId, 0x01000193);
        this.hash = Math.imul(hash ^ count, 0x01000193);
        return;
      }
      case CODE_KINDS.Case: {
        const hasOther = codeStore.names[node];
        const arms = (count - hasOther) / 2;
        items[out++] = arms;
        items[out++] = hasOther;
        this.length = out;
        hash = Math.imul(hash ^ arms, 0x01000193);
        this.hash = Math.imul(hash ^ hasOther, 0x01000193);
        return;
      }
      case CODE_KINDS.Let: {
        const defCount = count - 1;
        items[out++] = defCount;
        this.length = out;
        this.hash = Math.imul(hash ^ defCount, 0x01000193);
        for (let slot = first; slot < first + defCount; slot++) {
          const definition = codeStore.operands[slot];
          this.add(codeStore.names[definition]);
          this.addHead(codeStore, definition);
        }
        return;
      }
      case CODE_KINDS.Tuple:
      case CODE_KINDS.SetEnumeration:
        items[out++] = count;
        this.length = out;
        this.hash = Math.imul(hash ^ count, 0x01000193);
        return;
      case CODE_KINDS.Record: {
        this.ensure(out + count + 1);
        const recordItems = this.items;
        recordItems[out++] = count;
        hash = Math.imul(hash ^ count, 0x01000193);
        const names = codeStore.names;
        const operands = codeStore.operands;
        for (let slot = first; slot < first + count; slot++) {
          const fieldName = names[operands[slot]];
          recordItems[out++] = fieldName;
          hash = Math.imul(hash ^ fieldName, 0x01000193);
        }
        this.length = out;
        this.hash = hash;
        return;
      }
      case CODE_KINDS.Except: {
        const updateCount = count - 1;
        items[out++] = updateCount;
        this.length = out;
        this.hash = Math.imul(hash ^ updateCount, 0x01000193);
        for (let slot = first + 1; slot < first + count; slot++) {
          const update = codeStore.operands[slot];
          const steps = codeStore.counts[update] - 1;
          this.add(steps);
          for (let index = 0; index < steps; index++) {
            const step = codeStore.operands[codeStore.firsts[update] + index];
            if (codeStore.kinds[step] === CODE_KINDS.FieldStep) {
              this.add(-1);
              this.add(codeStore.names[step]);
            } else this.add(codeStore.counts[step]);
          }
        }
        return;
      }
      case CODE_KINDS.FunctionApplication: {
        const argCount = count - 1;
        items[out++] = argCount;
        this.length = out;
        this.hash = Math.imul(hash ^ argCount, 0x01000193);
        return;
      }
      case CODE_KINDS.FunctionConstruction:
      case CODE_KINDS.Exists: {
        const boundCount = count - 1;
        this.ensure(out + boundCount * 2 + 1);
        const boundItems = this.items;
        boundItems[out++] = boundCount;
        hash = Math.imul(hash ^ boundCount, 0x01000193);
        const names = codeStore.names;
        const operands = codeStore.operands;
        for (let slot = first; slot < first + boundCount; slot++) {
          const boundName = names[operands[slot]];
          boundItems[out++] = -1;
          hash = Math.imul(hash ^ -1, 0x01000193);
          boundItems[out++] = boundName;
          hash = Math.imul(hash ^ boundName, 0x01000193);
        }
        this.length = out;
        this.hash = hash;
        return;
      }
      default:
        this.length = out;
        this.hash = hash;
        return;
    }
  }
}
