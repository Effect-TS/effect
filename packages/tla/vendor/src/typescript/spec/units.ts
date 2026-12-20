import { getPresent } from "../../get-present";
import { decodeCodeUnits, getSequenceElements, type Value } from "../../values";
import {
  apply,
  boundIn,
  codeUnits,
  defineOperator,
  functionOf,
  ifThen,
  letIn,
  numeral,
  parenthesized,
  string,
  stringUnique,
  subscript,
  tuple,
  type CodeNode,
} from "./code-store";

export const CHARACTERS = new Map([
  [9, "\\t"],
  [10, "\\n"],
  [12, "\\f"],
  [13, "\\r"],
  ...Array.from(
    { length: 95 },
    (_value, index) =>
      [
        index + 32,
        index + 32 === 34 ? '\\"' : index + 32 === 92 ? "\\\\" : String.fromCharCode(index + 32),
      ] as const,
  ),
]);

export const isTlaString = (text: string) => !/[^\t\n\f\r\x20-\x7e]/.test(text);

const getUnitRuns = (text: string) => {
  const starts: number[] = [];
  const ends: number[] = [];
  let previous = -2;
  for (let offset = 0; offset < text.length;) {
    const point = getPresent(text.codePointAt(offset));
    offset += point < 0x10000 ? 1 : 2;
    if (point === previous + 1 && point !== 0x10000) ends[ends.length - 1] = offset;
    else {
      if ((starts.length + 1) * 16 > text.length) return undefined;
      starts.push(point);
      ends.push(offset);
    }
    previous = point;
  }
  return apply("CodeUnitsOfRuns", [tuple(starts.map(numeral)), tuple(ends.map(numeral))]);
};

const joinRange = <Item>(
  items: readonly Item[],
  start: number,
  end: number,
  join: (left: Item, right: Item) => Item,
): Item => {
  if (end - start === 1) return items[start];
  const middle = start + ((end - start) >> 1);
  return join(joinRange(items, start, middle, join), joinRange(items, middle, end, join));
};

export const joinInHalves = <Item>(
  items: readonly Item[],
  join: (left: Item, right: Item) => Item,
) => (items.length === 0 ? undefined : joinRange(items, 0, items.length, join));

export const getPatches = (patches: number[][]): CodeNode =>
  joinInHalves(
    patches.map((patch) => parenthesized(apply(":>", [numeral(patch[0]), numeral(patch[1])]))),
    (left, right) => parenthesized(apply("@@", [left, right])),
  ) ?? tuple([]);

export const getPatchedUnits = (text: string) => {
  const patches: number[][] = [];
  const plain = text.replace(/[^\t\n\f\r\x20-\x7e]/g, (character, position: number) => {
    patches.push([position + 1, character.charCodeAt(0)]);
    return "?";
  });
  const units = apply("StringUnits", [plain.length >= 256 ? stringUnique(plain) : string(plain)]);
  return patches.length === 0
    ? units
    : letIn(
        [defineOperator("u", [], units), defineOperator("p", [], getPatches(patches))],
        functionOf(
          [boundIn("i", apply("DOMAIN", ["u"]))],
          ifThen(
            apply("\\in", ["i", apply("DOMAIN", ["p"])]),
            subscript("p", ["i"]),
            subscript("u", ["i"]),
          ),
        ),
      );
};

export const getUnitsText = (value: Value): string =>
  decodeCodeUnits(Array.from(getSequenceElements(value) ?? [], Number));

const HEX = "0123456789abcdef";

const getHexUnits = (text: string) => {
  const digits = new Uint8Array(text.length * 4);
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    for (let digit = 0; digit < 4; digit++) {
      digits[index * 4 + digit] = HEX.charCodeAt((unit >>> (12 - digit * 4)) & 15);
    }
  }
  const decoded = new TextDecoder().decode(digits);
  return apply("HexUnits", [decoded.length >= 256 ? stringUnique(decoded) : string(decoded)]);
};

export const getEncodedUnits = (text: string) =>
  text.length < 4096 && !isTlaString(text) ? codeUnits(text) : getSourceUnits(text);

export const getSourceUnits = (text: string) => {
  if (isTlaString(text)) {
    return apply("StringUnits", [text.length >= 256 ? stringUnique(text) : string(text)]);
  }
  if (text.length < 4096) return getHexUnits(text);
  const runs = getUnitRuns(text);
  if (runs !== undefined) return runs;

  const maxPatches = text.length / 32;
  let patches = 0;
  for (let index = 0; index < text.length; index++) {
    if (CHARACTERS.has(text.charCodeAt(index))) continue;
    patches++;
    if (patches > maxPatches) return getHexUnits(text);
  }
  return getPatchedUnits(text);
};

const MAX_UNITS_OF_CACHE = 4096;
const unitsOfCache = new Map<string, string>();

export const getUnitsOf = (text: string) => {
  const len = text.length;
  if (len === 0) return "<<>>";
  if (len <= 64) {
    const cached = unitsOfCache.get(text);
    if (cached !== undefined) return cached;
  }
  let out = `<<${text.charCodeAt(0)}`;
  for (let index = 1; index < len; index++) {
    out += `, ${text.charCodeAt(index)}`;
  }
  out += ">>";
  if (len <= 64 && unitsOfCache.size < MAX_UNITS_OF_CACHE) {
    unitsOfCache.set(text, out);
  }
  return out;
};
