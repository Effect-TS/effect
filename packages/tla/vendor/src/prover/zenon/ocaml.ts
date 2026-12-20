const TWO_32 = 4294967296;
const INV_TWO_32 = 1 / TWO_32;

const PAIR_HEADER = 0x800;

const MEANINGFUL_LIMIT = 10;

const encoder = new TextEncoder();

const rotateLeft = (value: number, count: number) => (value << count) | (value >>> (32 - count));

const mix = (hash: number, data: number) => {
  const scrambled = Math.imul(rotateLeft(Math.imul(data, 0xcc9e2d51), 15), 0x1b873593);
  return (Math.imul(rotateLeft(hash ^ scrambled, 13), 5) + 0xe6546b64) | 0;
};

const finalMix = (hash: number) => {
  const first = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35);
  return ((second ^ (second >>> 16)) >>> 0) & 0x3fffffff;
};

const mixUtf8 = (hash: number, value: string) => {
  const bytes = encoder.encode(value);
  let mixed = hash;
  for (let index = 0; index < bytes.length; index += 4) {
    mixed = mix(
      mixed,
      bytes[index] |
        ((bytes[index + 1] ?? 0) << 8) |
        ((bytes[index + 2] ?? 0) << 16) |
        ((bytes[index + 3] ?? 0) << 24),
    );
  }
  return mixed ^ bytes.length;
};

const mixInt = (hash: number, high: number, low: number) => {
  const taggedHigh = (high << 1) | (low >>> 31);
  return mix(hash, taggedHigh ^ (taggedHigh >> 31) ^ ((low << 1) | 1));
};

const mixAscii = (hash: number, value: string): number | undefined => {
  const length = value.length;
  let mixed = hash;
  let index = 0;
  for (; index + 3 < length; index += 4) {
    const first = value.charCodeAt(index);
    const second = value.charCodeAt(index + 1);
    const third = value.charCodeAt(index + 2);
    const fourth = value.charCodeAt(index + 3);
    if ((first | second | third | fourth) >= 128) return undefined;
    mixed = mix(mixed, first | (second << 8) | (third << 16) | (fourth << 24));
  }
  if (index < length) {
    const first = value.charCodeAt(index);
    const second = index + 1 < length ? value.charCodeAt(index + 1) : 0;
    const third = index + 2 < length ? value.charCodeAt(index + 2) : 0;
    if ((first | second | third) >= 128) return undefined;
    mixed = mix(mixed, first | (second << 8) | (third << 16));
  }
  return mixed ^ length;
};

const mixString = (hash: number, value: string) => {
  const fast = mixAscii(hash, value);
  return fast !== undefined ? fast : mixUtf8(hash, value);
};

export const createHasher = () => ({
  hashString: (value: string) => finalMix(mixString(0, value)),
  hashIntAndStrings: (high: number, low: number, strings: string[]) => {
    let hash = mixInt(mix(0, PAIR_HEADER), high, low);
    let meaningful = MEANINGFUL_LIMIT - 1;
    for (let index = 0; index < strings.length; index++) {
      if (meaningful === 0) return finalMix(hash);
      hash = mixString(mix(hash, PAIR_HEADER), strings[index]);
      meaningful--;
    }
    return finalMix(meaningful === 0 ? hash : mixInt(hash, 0, 0));
  },
});

export interface Int63 {
  high: number;
  low: number;
}

export const combine = (left: Int63, right: Int63): Int63 => {
  const product = right.low * 131;
  const productLow = product >>> 0;
  const productCarry = (product - productLow) * INV_TWO_32;
  const sum = left.low + productLow + 1;
  const isOverflow = sum >= TWO_32;
  return {
    high: (((left.high + right.high * 131 + productCarry + (isOverflow ? 1 : 0)) | 0) << 1) >> 1,
    low: isOverflow ? sum - TWO_32 : sum,
  };
};

export const toInt63 = (value: number): Int63 => ({ high: 0, low: value });

const mergeReversed = <Item>(
  first: Item[],
  second: Item[],
  takesFirst: (left: Item, right: Item) => boolean,
) => {
  const merged: Item[] = [];
  let firstIndex = 0;
  let secondIndex = 0;
  while (firstIndex < first.length && secondIndex < second.length) {
    if (takesFirst(first[firstIndex], second[secondIndex])) merged.push(first[firstIndex++]);
    else merged.push(second[secondIndex++]);
  }
  while (firstIndex < first.length) merged.push(first[firstIndex++]);
  while (secondIndex < second.length) merged.push(second[secondIndex++]);
  return merged.reverse();
};

// OCaml's List.sort, step for step, so that a comparison that isn't a total order still gives Zenon's result.
export const stableSort = <Item>(items: Item[], compare: (left: Item, right: Item) => number) => {
  const sortRun = (count: number, start: number, isReversed: boolean): Item[] => {
    const isBefore = (left: Item, right: Item) =>
      isReversed ? compare(left, right) > 0 : compare(left, right) <= 0;
    if (count === 2) {
      const first = items[start];
      const second = items[start + 1];
      return isBefore(first, second) ? [first, second] : [second, first];
    }
    if (count === 3) {
      const first = items[start];
      const second = items[start + 1];
      const third = items[start + 2];
      if (isBefore(first, second)) {
        if (isBefore(second, third)) return [first, second, third];
        return isBefore(first, third) ? [first, third, second] : [third, first, second];
      }
      if (isBefore(first, third)) return [second, first, third];
      return isBefore(second, third) ? [second, third, first] : [third, second, first];
    }
    const firstCount = count >> 1;
    const left = sortRun(firstCount, start, !isReversed);
    const right = sortRun(count - firstCount, start + firstCount, !isReversed);
    return isReversed
      ? mergeReversed(left, right, (first, second) => compare(first, second) <= 0)
      : mergeReversed(left, right, (first, second) => compare(first, second) > 0);
  };
  return items.length < 2 ? [...items] : sortRun(items.length, 0, false);
};
