import {
  CanonicalPage,
  convertAndCacheSet,
  createUnfingerprintableError,
  getIntervalSize,
  getPageRecord,
  getStringOrderEpoch,
  getStringRank,
  isCanonicalPage,
  isFunctionValue,
  isModelValue,
  isNormalizedSet,
  isWrittenSlot,
  setNormalized,
  TextUnits,
  toFiniteFunction,
  VALUE_TEXT_UNITS,
  VALUE_UNSORTED,
  valuesEqual,
  type FunctionValue,
  type ModelValue,
  type ObjectValue,
  type Value,
} from "../values";

// TLC's FP64.Polys, the irreducible polynomials that -fp picks from.
const POLYNOMIALS = [
  0x911498ae0e66bad6n,
  0xda8a0ba66dae0181n,
  0xc02f176b8f268d9fn,
  0xd617bb1220fc7812n,
  0xc6fd951ad34f9f74n,
  0xdd1897bd991704d4n,
  0xf5394c541cbfd343n,
  0xb1dded37b5c7b8f7n,
  0xb713ff61039dc632n,
  0xdfb340cb2fb03d43n,
  0xbc3e7e4c5ecb76a3n,
  0xdbb4b1349cd7058an,
  0xf53e9dcb9e915cdfn,
  0xca5f58e90dd01848n,
  0x80e7ff4406891aa1n,
  0xab541bf881fa8571n,
  0xbf274e07ac5499d5n,
  0x939b1ea933040a4en,
  0xb791a595448d75b1n,
  0x8bf88d6ef85563a2n,
  0xecb33ec339513a53n,
  0xfa2d3e722db5208an,
  0xb4e2058aac479d24n,
  0xafbd6474e7213b82n,
  0x98c1694d14ffaeefn,
  0xe188fb5c0a125e24n,
  0xfa71cc3865487d80n,
  0x891135f7c1c94569n,
  0xcf77cdd16d22e3e6n,
  0xeb5e3a1d2e2bb4b5n,
  0x92f7f5b69cd00c55n,
  0xa9fbbe40ca3b9ae9n,
  0x84a7b33d85295bden,
  0xebd4680dbb6fdee2n,
  0xa31fc46a0583b4d0n,
  0xa792c94f15de3e49n,
  0xd9d60a9feff4521an,
  0x9227ba31dfdda04bn,
  0xfb4c89c607ce162dn,
  0xa89b3b2e01479cc0n,
  0xb35a0c2a28b89f7dn,
  0x91d0b700b99d9ec2n,
  0xf0646bbda05020b0n,
  0xcb5d5f63ce043056n,
  0xd276b6a04f42a1b8n,
  0xbc1a7a7dbfeb47a3n,
  0xe138acff7a963036n,
  0xed860223c1557ee7n,
  0x9b2491e980150ab6n,
  0xe7e03dd8a5b4e59en,
  0xaaa3f5eac516783cn,
  0xfe78cc267a724180n,
  0xc22519a21edfac64n,
  0xcdb2941933fec60fn,
  0xc5f485551ef38aa1n,
  0xa19293d250bd3335n,
  0xa4d4c215a50b7afen,
  0xc1155176406a5070n,
  0xecadaa8200e123ecn,
  0xbacfe629d58b2f08n,
  0xded991082148cb42n,
  0x9a0ccbe5deaa88dbn,
  0x9a83246f342061bbn,
  0xb71482842297ab05n,
  0xf2407eeb997592bdn,
  0xb7b43d4b5c4c4bccn,
  0xb339a2568221ffe7n,
  0xdb4b6b379446ef9en,
  0xe43c205bb5c0b2b6n,
  0xe8e1d141f19d6db0n,
  0xd19e8710a4ea1c86n,
  0x9704cecfa8d6d07bn,
  0xb0a35716162c3f26n,
  0xa2a68c0cf56390acn,
  0xe4a74bc601c95b46n,
  0xe668fff675595e56n,
  0xe0ea77ebe06fabbbn,
  0xa8bb94f585279523n,
  0xbeb667b42b684f21n,
  0xd7b65410189e28afn,
  0x85722037beffc5b9n,
  0xe7e7c5f773426204n,
  0xa5fd0cc8e060c6f4n,
  0xb8f91ee9065dcf95n,
  0xb4047008040f8b50n,
  0xecb9ab6291c8cfccn,
  0xe08bb9b70caad6dfn,
  0xd6e086a301d95d56n,
  0xf6a808f5f3fb9da3n,
  0xfa74b8a8ef86fbc5n,
  0xa0b6b33ba9e6381cn,
  0x8c78703427873dbbn,
  0xc5516ea423011021n,
  0xb075cce8528ae7e2n,
  0x92e4a37979e2b13bn,
  0xafc9ab000ed81026n,
  0xf1873f2a861a518an,
  0xf885d6b35770192cn,
  0xd2a82f27f71f5f7en,
  0xd5e7a4dd8beb2d9fn,
  0xbab9e7e65dc23e0fn,
  0xd5fc877c0bdf5b85n,
  0xab428169b9f31c02n,
  0xb7b1351f9266d3ean,
  0xfad564914328f635n,
  0x9623ecb1000db9bdn,
  0x88d371ec6644c892n,
  0xd0a71270573e271cn,
  0xbd200d763f9d81b4n,
  0x8484fd96374bf2ean,
  0xe0d0810749432294n,
  0x8ebe9dadc88658ban,
  0xf6268c58993ae542n,
  0xd6cc88fed0d359c9n,
  0xbcaddb8d40a16690n,
  0x92817c6db421cbf6n,
  0xac63721120a371b5n,
  0xd6cc137fdced0820n,
  0xf1c5fbaebb617bd7n,
  0xac35d78c765237a5n,
  0xbd0a471fa9a23116n,
  0x943a7031b946a5aen,
  0xe4e83520cb1aaebbn,
  0xe92a4b73246dd124n,
  0xafc1e070787c4c86n,
  0xdfe84d42cf06286bn,
  0x8b29ec962e4b964bn,
  0x807eb5de812ede0fn,
  0xa3cd71299c8b3bfdn,
  0x845b8031ef886f35n,
  0x91f5a5fa9c5515a5n,
];

export const FINGERPRINT_POLYNOMIAL_COUNT = POLYNOMIALS.length;

const SLICE_HIGH_0 = new Int32Array(256);
const SLICE_HIGH_1 = new Int32Array(256);
const SLICE_HIGH_2 = new Int32Array(256);
const SLICE_HIGH_3 = new Int32Array(256);
const SLICE_LOW_0 = new Int32Array(256);
const SLICE_LOW_1 = new Int32Array(256);
const SLICE_LOW_2 = new Int32Array(256);
const SLICE_LOW_3 = new Int32Array(256);
const POLYNOMIAL_BYTE = 0x80;
let high = 0;
let low = 0;
let activePolynomialIndex = 0;
const zeroPowerTables: (Int32Array | undefined)[] = [];

const MIN_CACHED_BYTES = 160;
const MAX_CACHED_VALUES = 1 << 20;
const MAX_HASH_PAGES = 4096;
const MAX_HASH_SLOTS = 32768;
let cacheSlab = new Int32Array(3 * 4096);
let cacheCount = 0;
let valueExtCache = new WeakMap<object, number>();
const pageByHash = new Map<number, CanonicalPage>();
const slotByHash = new Map<number, FunctionValue>();
let cacheEpoch = -1;

const syncFingerprintCache = () => {
  const epoch = getStringOrderEpoch() * 256 + activePolynomialIndex;
  if (epoch !== cacheEpoch) {
    cacheEpoch = epoch;
    valueExtCache = new WeakMap();
    pageByHash.clear();
    slotByHash.clear();
    cacheCount = 0;
  }
};

const storeCachedExtension = (target: object, byteLen: number, subHigh: number, subLow: number) => {
  if (cacheCount >= MAX_CACHED_VALUES) {
    valueExtCache = new WeakMap();
    pageByHash.clear();
    slotByHash.clear();
    cacheCount = 0;
  }
  const offset = cacheCount * 3;
  if (offset + 3 > cacheSlab.length) {
    const grown = new Int32Array(cacheSlab.length * 2);
    grown.set(cacheSlab);
    cacheSlab = grown;
  }
  cacheSlab[offset] = byteLen;
  cacheSlab[offset + 1] = subHigh;
  cacheSlab[offset + 2] = subLow;
  cacheCount++;
  valueExtCache.set(target, offset);
};

const applyZeroTable = (table: Int32Array) => {
  const m = low;
  const g = high;
  low =
    table[m & 255] ^
    table[256 | ((m >>> 8) & 255)] ^
    table[512 | ((m >>> 16) & 255)] ^
    table[768 | (m >>> 24)] ^
    table[1024 | (g & 255)] ^
    table[1280 | ((g >>> 8) & 255)] ^
    table[1536 | ((g >>> 16) & 255)] ^
    table[1792 | (g >>> 24)];
  high =
    table[2048 | (m & 255)] ^
    table[2304 | ((m >>> 8) & 255)] ^
    table[2560 | ((m >>> 16) & 255)] ^
    table[2816 | (m >>> 24)] ^
    table[3072 | (g & 255)] ^
    table[3328 | ((g >>> 8) & 255)] ^
    table[3584 | ((g >>> 16) & 255)] ^
    table[3840 | (g >>> 24)];
};

const squareZeroTable = (source: Int32Array): Int32Array => {
  const next = new Int32Array(4096);
  for (let pos = 0; pos < 8; pos++) {
    const base = pos << 8;
    const hiBase = 2048 | base;
    for (let bit = 1; bit < 256; bit <<= 1) {
      const m = source[base | bit];
      const g = source[hiBase | bit];
      next[base | bit] =
        source[m & 255] ^
        source[256 | ((m >>> 8) & 255)] ^
        source[512 | ((m >>> 16) & 255)] ^
        source[768 | (m >>> 24)] ^
        source[1024 | (g & 255)] ^
        source[1280 | ((g >>> 8) & 255)] ^
        source[1536 | ((g >>> 16) & 255)] ^
        source[1792 | (g >>> 24)];
      next[hiBase | bit] =
        source[2048 | (m & 255)] ^
        source[2304 | ((m >>> 8) & 255)] ^
        source[2560 | ((m >>> 16) & 255)] ^
        source[2816 | (m >>> 24)] ^
        source[3072 | (g & 255)] ^
        source[3328 | ((g >>> 8) & 255)] ^
        source[3584 | ((g >>> 16) & 255)] ^
        source[3840 | (g >>> 24)];
    }
    for (let byte = 3; byte < 256; byte++) {
      const lowBit = byte & -byte;
      const rest = byte ^ lowBit;
      if (rest === 0) continue;
      next[base | byte] = next[base | rest] ^ next[base | lowBit];
      next[hiBase | byte] = next[hiBase | rest] ^ next[hiBase | lowBit];
    }
  }
  return next;
};

const getZeroPowerTable = (power: number): Int32Array => {
  let table = zeroPowerTables[power];
  if (table !== undefined) return table;
  table = power === 4 ? getZeroRunTable(16) : squareZeroTable(getZeroPowerTable(power - 1));
  zeroPowerTables[power] = table;
  return table;
};

const shiftHighLowByBytes = (length: number) => {
  if (high === 0 && low === 0) return;
  let remaining = length & 15;
  for (; remaining >= 4; remaining -= 4) {
    const first = low & 0xff;
    const second = (low >>> 8) & 0xff;
    const third = (low >>> 16) & 0xff;
    const fourth = low >>> 24;
    low =
      high ^ SLICE_LOW_3[first] ^ SLICE_LOW_2[second] ^ SLICE_LOW_1[third] ^ SLICE_LOW_0[fourth];
    high = SLICE_HIGH_3[first] ^ SLICE_HIGH_2[second] ^ SLICE_HIGH_1[third] ^ SLICE_HIGH_0[fourth];
  }
  for (; remaining > 0; remaining--) {
    const index = low & 0xff;
    low = ((low >>> 8) | (high << 24)) ^ SLICE_LOW_0[index];
    high = (high >>> 8) ^ SLICE_HIGH_0[index];
  }
  let blocks = length >>> 4;
  for (let power = 4; blocks !== 0; blocks >>>= 1, power++) {
    if ((blocks & 1) !== 0) applyZeroTable(getZeroPowerTable(power));
  }
};

export const getFingerprintPolynomial = () =>
  (BigInt(SLICE_HIGH_0[POLYNOMIAL_BYTE] >>> 0) << 32n) | BigInt(SLICE_LOW_0[POLYNOMIAL_BYTE] >>> 0);

const extendByte = (byte: number) => {
  const index = (byte ^ low) & 0xff;
  low = ((low >>> 8) | (high << 24)) ^ SLICE_LOW_0[index];
  high = (high >>> 8) ^ SLICE_HIGH_0[index];
};

const extendSlice = (
  previousLow: Int32Array,
  previousHigh: Int32Array,
  nextLow: Int32Array,
  nextHigh: Int32Array,
) => {
  for (let byte = 0; byte < 256; byte++) {
    const index = previousLow[byte] & 0xff;
    nextLow[byte] = ((previousLow[byte] >>> 8) | (previousHigh[byte] << 24)) ^ SLICE_LOW_0[index];
    nextHigh[byte] = (previousHigh[byte] >>> 8) ^ SLICE_HIGH_0[index];
  }
};

export const setFingerprintPolynomial = (index: number) => {
  activePolynomialIndex = index;
  zeroPowerTables.length = 0;
  cacheEpoch = -1;
  const polynomial = POLYNOMIALS[index];
  const powers: bigint[] = [];
  for (let power = 1n << 63n; powers.length < 72;) {
    powers.push(power);
    power = (power >> 1n) ^ ((power & 1n) === 0n ? 0n : polynomial);
  }
  const bytePowers = powers.slice(64, 72).reverse();
  for (let byte = 0; byte < 256; byte++) {
    const entry = bytePowers.reduce(
      (value, power, bit) => ((byte >> bit) & 1 ? value ^ power : value),
      0n,
    );
    SLICE_HIGH_0[byte] = Number(BigInt.asIntN(32, entry >> 32n));
    SLICE_LOW_0[byte] = Number(BigInt.asIntN(32, entry));
  }
  const highs = [SLICE_HIGH_0, SLICE_HIGH_1, SLICE_HIGH_2, SLICE_HIGH_3];
  const lows = [SLICE_LOW_0, SLICE_LOW_1, SLICE_LOW_2, SLICE_LOW_3];
  for (let zeros = 1; zeros < 4; zeros++) {
    extendSlice(lows[zeros - 1], highs[zeros - 1], lows[zeros], highs[zeros]);
  }
};

setFingerprintPolynomial(0);

const extendInt = (word: number) => {
  const mixed = low ^ word;
  const first = mixed & 0xff;
  const second = (mixed >>> 8) & 0xff;
  const third = (mixed >>> 16) & 0xff;
  const fourth = mixed >>> 24;
  low = high ^ SLICE_LOW_3[first] ^ SLICE_LOW_2[second] ^ SLICE_LOW_1[third] ^ SLICE_LOW_0[fourth];
  high = SLICE_HIGH_3[first] ^ SLICE_HIGH_2[second] ^ SLICE_HIGH_1[third] ^ SLICE_HIGH_0[fourth];
};

const BOOL_VALUE = 0;
const INT_VALUE = 1;
const STRING_VALUE = 3;
const SET_ENUM_VALUE = 5;
const FCN_RCD_VALUE = 9;
const MODEL_VALUE = 21;

const extendScalar = (value: boolean | number | string | ModelValue) => {
  if (typeof value === "boolean") {
    extendByte(BOOL_VALUE);
    extendByte(value ? 116 : 102);
    return 2;
  }
  if (typeof value === "number") {
    extendByte(INT_VALUE);
    extendInt(value);
    return 5;
  }
  if (typeof value === "string") {
    extendByte(STRING_VALUE);
    extendInt(value.length);
    const whole = value.length & ~3;
    for (let index = 0; index < whole; index += 4) {
      extendInt(
        (value.charCodeAt(index) & 0xff) |
          ((value.charCodeAt(index + 1) & 0xff) << 8) |
          ((value.charCodeAt(index + 2) & 0xff) << 16) |
          ((value.charCodeAt(index + 3) & 0xff) << 24),
      );
    }
    for (let index = whole; index < value.length; index++) extendByte(value.charCodeAt(index));
    return 5 + value.length;
  }
  extendByte(MODEL_VALUE);
  extendInt(getStringRank(value.name) + 1);
  return 5;
};

export const getExtension = (value: Value) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  const extension = [extendValue(value), high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getPairExtension = (first: Value, second: Value) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  const length = extendValue(first) + extendValue(second);
  const extension = [length, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getRecordHeaderExtension = (fieldCount: number, firstFieldName: string) => {
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  extendByte(FCN_RCD_VALUE);
  extendInt(fieldCount);
  const length = 5 + extendScalar(firstFieldName);
  const extension = [length, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getRecordHeaderValueExtension = (
  fieldCount: number,
  firstFieldName: string,
  firstValue: Value,
) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  extendByte(FCN_RCD_VALUE);
  extendInt(fieldCount);
  const length = 5 + extendScalar(firstFieldName) + extendValue(firstValue);
  const extension = [length, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getRecordTwoFieldExtension = (
  fieldCount: number,
  firstFieldName: string,
  firstValue: Value,
  secondFieldName: string,
  secondValue: Value,
) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  extendByte(FCN_RCD_VALUE);
  extendInt(fieldCount);
  const length =
    5 +
    extendScalar(firstFieldName) +
    extendValue(firstValue) +
    extendScalar(secondFieldName) +
    extendValue(secondValue);
  const extension = [length, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getQuadExtension = (
  firstKey: Value,
  firstValue: Value,
  secondKey: Value,
  secondValue: Value,
) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  const length =
    extendValue(firstKey) +
    extendValue(firstValue) +
    extendValue(secondKey) +
    extendValue(secondValue);
  const extension = [length, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getSetHeaderExtension = (length: number): [number, number, number] => {
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  extendSet(length);
  const extension: [number, number, number] = [5, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const getFunctionHeaderExtension = (length: number): [number, number, number] => {
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  extendFunction(length);
  const extension: [number, number, number] = [5, high, low];
  high = outerHigh;
  low = outerLow;
  return extension;
};

export const extendZeros = (
  startHigh: number,
  startLow: number,
  length: number,
): [number, number] => {
  if (length >= 16) {
    const outerHigh = high;
    const outerLow = low;
    high = startHigh;
    low = startLow;
    shiftHighLowByBytes(length);
    const result: [number, number] = [high, low];
    high = outerHigh;
    low = outerLow;
    return result;
  }
  let h = startHigh;
  let l = startLow;
  let remaining = length;
  for (; remaining >= 4; remaining -= 4) {
    const first = l & 0xff;
    const second = (l >>> 8) & 0xff;
    const third = (l >>> 16) & 0xff;
    const fourth = l >>> 24;
    l = h ^ SLICE_LOW_3[first] ^ SLICE_LOW_2[second] ^ SLICE_LOW_1[third] ^ SLICE_LOW_0[fourth];
    h = SLICE_HIGH_3[first] ^ SLICE_HIGH_2[second] ^ SLICE_HIGH_1[third] ^ SLICE_HIGH_0[fourth];
  }
  for (; remaining > 0; remaining--) {
    const index = l & 0xff;
    l = ((l >>> 8) | (h << 24)) ^ SLICE_LOW_0[index];
    h = (h >>> 8) ^ SLICE_HIGH_0[index];
  }
  return [h, l];
};

export const combineExtensions = (
  firstLen: number,
  firstHigh: number,
  firstLow: number,
  secondLen: number,
  secondHigh: number,
  secondLow: number,
): [number, number, number] => {
  const [h, l] = extendZeros(firstHigh, firstLow, secondLen);
  return [firstLen + secondLen, h ^ secondHigh, l ^ secondLow];
};

const getByteCode = (byte: string) =>
  `m = (${byte} ^ l) & 255; l = ((l >>> 8) | (h << 24)) ^ L0[m]; h = (h >>> 8) ^ H0[m];`;
const getWordCode = (word: string) =>
  `m = l ^ ${word}; l = h ^ L3[m & 255] ^ L2[(m >>> 8) & 255] ^ L1[(m >>> 16) & 255] ^ L0[m >>> 24]; h = H3[m & 255] ^ H2[(m >>> 8) & 255] ^ H1[(m >>> 16) & 255] ^ H0[m >>> 24];`;

const getZeroRunCode = (table: string) =>
  `m = l; g = h; l = ${table}[m & 255] ^ ${table}[256 | ((m >>> 8) & 255)] ^ ${table}[512 | ((m >>> 16) & 255)] ^ ${table}[768 | (m >>> 24)] ^ ${table}[1024 | (g & 255)] ^ ${table}[1280 | ((g >>> 8) & 255)] ^ ${table}[1536 | ((g >>> 16) & 255)] ^ ${table}[1792 | (g >>> 24)]; h = ${table}[2048 | (m & 255)] ^ ${table}[2304 | ((m >>> 8) & 255)] ^ ${table}[2560 | ((m >>> 16) & 255)] ^ ${table}[2816 | (m >>> 24)] ^ ${table}[3072 | (g & 255)] ^ ${table}[3328 | ((g >>> 8) & 255)] ^ ${table}[3584 | ((g >>> 16) & 255)] ^ ${table}[3840 | (g >>> 24)];`;
const getZeroBytesCode = (length: string) =>
  `{ let r = ${length}; if (r === 5) { ${getFixedZeroBytesCode(5)} } else { for (; r >= 4; r -= 4) { ${getWordCode("0")} } for (; r > 0; r--) { ${getByteCode("0")} } } }`;

const getFixedZeroBytesCode = (length: number) => {
  const parts: string[] = [];
  let remaining = length;
  for (; remaining >= 4; remaining -= 4) parts.push(getWordCode("0"));
  for (; remaining > 0; remaining--) parts.push(getByteCode("0"));
  return parts.join(" ");
};

export const FINGERPRINT_CODE = {
  integer: (value: string) => `${getByteCode(String(INT_VALUE))} ${getWordCode(value)}`,
  boolean: (value: string) =>
    `${getByteCode(String(BOOL_VALUE))} ${getByteCode(`(${value} ? 116 : 102)`)}`,
  set: (length: string) => `${getByteCode(String(SET_ENUM_VALUE))} ${getWordCode(length)}`,
  function: (length: string) => `${getByteCode(String(FCN_RCD_VALUE))} ${getWordCode(length)}`,
  scalar: (length: string, scalarHigh: string, scalarLow: string) =>
    `${getZeroBytesCode(length)} h ^= ${scalarHigh}; l ^= ${scalarLow};`,
  scalarFixed: (length: number, scalarHigh: string, scalarLow: string) =>
    `${getFixedZeroBytesCode(length)} h ^= ${scalarHigh}; l ^= ${scalarLow};`,
  scalarRun: (table: string, scalarHigh: string, scalarLow: string) =>
    `{ const z = ${table}; ${getZeroRunCode("z")} } h ^= ${scalarHigh}; l ^= ${scalarLow};`,
  scalarLookupRun: (length: string, scalarHigh: string, scalarLow: string) =>
    `{ const z = Z[${length}]; ${getZeroRunCode("z")} } h ^= ${scalarHigh}; l ^= ${scalarLow};`,
  scalarLookup: (length: string, scalarHigh: string, scalarLow: string) =>
    `{ const z = Z[${length}]; if (z !== undefined && z.length !== 0) { ${getZeroRunCode("z")} } else ${getZeroBytesCode(length)} } h ^= ${scalarHigh}; l ^= ${scalarLow};`,
  scalarMaybeRun: (table: string, length: string, scalarHigh: string, scalarLow: string) =>
    `{ const z = ${table}; if (z !== undefined) { ${getZeroRunCode("z")} } else ${getZeroBytesCode(length)} } h ^= ${scalarHigh}; l ^= ${scalarLow};`,
};

const fillZeroRunTables = (tables: Int32Array[], firstLength: number, lastLength: number) => {
  const sliceLow = new Int32Array(SLICE_LOW_0);
  const sliceHigh = new Int32Array(SLICE_HIGH_0);
  for (let length = 1; length <= lastLength; length++) {
    if (length > 1) extendSlice(sliceLow, sliceHigh, sliceLow, sliceHigh);
    const end = Math.min(length + 7, lastLength);
    for (let run = Math.max(length, firstLength); run <= end; run++) {
      const table = tables[run - firstLength];
      if (table.length === 0) continue;
      const offset = (run - length) * 256;
      table.set(sliceLow, offset);
      table.set(sliceHigh, 2048 + offset);
    }
  }
};

export const getZeroRunTable = (length: number): Int32Array => {
  const table = new Int32Array(4096);
  fillZeroRunTables([table], length, length);
  return table;
};

export const getZeroRunTables = (runs: ReadonlySet<number>, longest: number) => {
  const empty = new Int32Array(0);
  const tables = Array.from({ length: longest + 1 }, () => empty);
  let lastLength = 0;
  for (const length of runs) {
    tables[length] = new Int32Array(4096);
    if (length > lastLength) lastLength = length;
  }
  if (lastLength > 0) fillZeroRunTables(tables, 0, lastLength);
  return tables;
};

export const getZeroRunTableBatch = (lengths: readonly number[]): Map<number, Int32Array> => {
  const result = new Map<number, Int32Array>();
  let maxLength = 0;
  for (let index = 0; index < lengths.length; index++) {
    const length = lengths[index];
    if (length >= 8 && length > maxLength) maxLength = length;
  }
  if (maxLength < 8) return result;
  const lows = [SLICE_LOW_0];
  const highs = [SLICE_HIGH_0];
  while (lows.length < maxLength) {
    const previousLow = lows[lows.length - 1];
    const previousHigh = highs[highs.length - 1];
    const innerLow = new Int32Array(256);
    const innerHigh = new Int32Array(256);
    for (let byte = 0; byte < 256; byte++) {
      const index = previousLow[byte] & 0xff;
      innerLow[byte] =
        ((previousLow[byte] >>> 8) | (previousHigh[byte] << 24)) ^ SLICE_LOW_0[index];
      innerHigh[byte] = (previousHigh[byte] >>> 8) ^ SLICE_HIGH_0[index];
    }
    lows.push(innerLow);
    highs.push(innerHigh);
  }
  for (let index = 0; index < lengths.length; index++) {
    const length = lengths[index];
    if (length < 8 || result.has(length)) continue;
    const table = new Int32Array(4096);
    for (let position = 0; position < 8; position++) {
      table.set(lows[length - 1 - position], position * 256);
      table.set(highs[length - 1 - position], 2048 + position * 256);
    }
    result.set(length, table);
  }
  return result;
};

export const getFingerprintTables = () => ({
  H0: SLICE_HIGH_0,
  H1: SLICE_HIGH_1,
  H2: SLICE_HIGH_2,
  H3: SLICE_HIGH_3,
  L0: SLICE_LOW_0,
  L1: SLICE_LOW_1,
  L2: SLICE_LOW_2,
  L3: SLICE_LOW_3,
  initialHigh: SLICE_HIGH_0[POLYNOMIAL_BYTE],
  initialLow: SLICE_LOW_0[POLYNOMIAL_BYTE],
});

export const extendFingerprint = (state: Int32Array, value: Value) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  low = state[0];
  high = state[1];
  extendValue(value);
  state[0] = low;
  state[1] = high;
  high = outerHigh;
  low = outerLow;
};

const extendSet = (length: number) => {
  extendByte(SET_ENUM_VALUE);
  extendInt(length);
};

const extendFunction = (length: number) => {
  extendByte(FCN_RCD_VALUE);
  extendInt(length);
};

const toFingerprintedSet = (value: ObjectValue) => {
  if (value.kind === "InfiniteSet" || value.kind === "SequenceSet") {
    throw createUnfingerprintableError(value);
  }
  return convertAndCacheSet(value);
};

// TLC's Value#fingerPrint normalizes the value in place, which sorts the fields of its records.
const extendValue = (value: Value): number => {
  if (typeof value !== "object" || isModelValue(value)) return extendScalar(value);
  if (isFunctionValue(value)) {
    const functionValue = toFiniteFunction(value);
    if (functionValue.writtenKeys !== undefined) functionValue.writtenKeys = undefined;
    if ((functionValue.flags & VALUE_UNSORTED) === 0) {
      if ((functionValue.flags & VALUE_TEXT_UNITS) !== 0 && functionValue instanceof TextUnits) {
        const text = functionValue.text;
        const count = text.length;
        if (count === 0) {
          extendFunction(0);
          return 5;
        }
        if (count >= 16) {
          const cached = valueExtCache.get(functionValue);
          if (cached !== undefined) {
            const byteLen = cacheSlab[cached];
            shiftHighLowByBytes(byteLen);
            high ^= cacheSlab[cached + 1];
            low ^= cacheSlab[cached + 2];
            return byteLen;
          }
          const outerHigh = high;
          const outerLow = low;
          high = 0;
          low = 0;
          extendFunction(count);
          for (let index = 0; index < count; index++) {
            extendByte(INT_VALUE);
            extendInt(index + 1);
            extendByte(INT_VALUE);
            extendInt(text.charCodeAt(index));
          }
          const byteLen = 5 + count * 10;
          const subHigh = high;
          const subLow = low;
          storeCachedExtension(functionValue, byteLen, subHigh, subLow);
          high = outerHigh;
          low = outerLow;
          shiftHighLowByBytes(byteLen);
          high ^= subHigh;
          low ^= subLow;
          return byteLen;
        }
        extendFunction(count);
        for (let index = 0; index < count; index++) {
          extendByte(INT_VALUE);
          extendInt(index + 1);
          extendByte(INT_VALUE);
          extendInt(text.charCodeAt(index));
        }
        return 5 + count * 10;
      }
      if (isCanonicalPage(functionValue)) {
        const cached = valueExtCache.get(functionValue);
        if (cached !== undefined) {
          const byteLen = cacheSlab[cached];
          shiftHighLowByBytes(byteLen);
          high ^= cacheSlab[cached + 1];
          low ^= cacheSlab[cached + 2];
          return byteLen;
        }
        const pageHash = functionValue.hash;
        if (pageHash !== 0 && pageHash !== -1) {
          const prevPage = pageByHash.get(pageHash);
          if (prevPage !== undefined) {
            const prevOff = valueExtCache.get(prevPage);
            if (prevOff !== undefined && valuesEqual(functionValue, prevPage)) {
              valueExtCache.set(functionValue, prevOff);
              const byteLen = cacheSlab[prevOff];
              shiftHighLowByBytes(byteLen);
              high ^= cacheSlab[prevOff + 1];
              low ^= cacheSlab[prevOff + 2];
              return byteLen;
            }
          }
        }
        const outerHigh = high;
        const outerLow = low;
        high = 0;
        low = 0;
        const recordCount = functionValue.records.length;
        const hashes = functionValue.hashes;
        extendFunction(recordCount);
        let byteLen = 5;
        for (let slot = 0; slot < recordCount; slot++) {
          byteLen += extendScalar(slot + 1);
          const record = getPageRecord(functionValue, slot);
          if (
            typeof record === "object" &&
            record.kind === "Function" &&
            (record.flags & VALUE_UNSORTED) === 0
          ) {
            const cachedSlot = valueExtCache.get(record);
            if (cachedSlot !== undefined) {
              if (record.writtenKeys !== undefined) record.writtenKeys = undefined;
              const sLen = cacheSlab[cachedSlot];
              shiftHighLowByBytes(sLen);
              high ^= cacheSlab[cachedSlot + 1];
              low ^= cacheSlab[cachedSlot + 2];
              byteLen += sLen;
              continue;
            }
            const slotHash = isWrittenSlot(functionValue, slot) ? record.hash : hashes[slot];
            if (slotHash !== 0 && slotHash !== -1) {
              const prevSlot = slotByHash.get(slotHash);
              if (prevSlot !== undefined) {
                const prevOff = valueExtCache.get(prevSlot);
                if (prevOff !== undefined && valuesEqual(record, prevSlot)) {
                  if (record.writtenKeys !== undefined) record.writtenKeys = undefined;
                  valueExtCache.set(record, prevOff);
                  const sLen = cacheSlab[prevOff];
                  shiftHighLowByBytes(sLen);
                  high ^= cacheSlab[prevOff + 1];
                  low ^= cacheSlab[prevOff + 2];
                  byteLen += sLen;
                  continue;
                }
              }
            }
            const sLen = extendValue(record);
            byteLen += sLen;
            if (slotHash !== 0 && slotHash !== -1 && valueExtCache.has(record)) {
              if (slotByHash.size >= MAX_HASH_SLOTS) slotByHash.clear();
              slotByHash.set(slotHash, record);
            }
            continue;
          }
          byteLen += extendValue(record);
        }
        const subHigh = high;
        const subLow = low;
        storeCachedExtension(functionValue, byteLen, subHigh, subLow);
        if (pageHash !== 0 && pageHash !== -1) {
          if (pageByHash.size >= MAX_HASH_PAGES) pageByHash.clear();
          pageByHash.set(pageHash, functionValue);
        }
        high = outerHigh;
        low = outerLow;
        shiftHighLowByBytes(byteLen);
        high ^= subHigh;
        low ^= subLow;
        return byteLen;
      }
      const domain = functionValue.domain;
      const count = domain.length;
      if (count === 0) {
        extendFunction(0);
        return 5;
      }
      const cached = valueExtCache.get(functionValue);
      if (cached !== undefined) {
        const byteLen = cacheSlab[cached];
        shiftHighLowByBytes(byteLen);
        high ^= cacheSlab[cached + 1];
        low ^= cacheSlab[cached + 2];
        return byteLen;
      }
      const outerHigh = high;
      const outerLow = low;
      high = 0;
      low = 0;
      const range = functionValue.range;
      extendFunction(count);
      let byteLen = 5;
      for (let index = 0; index < count; index++) {
        byteLen += extendValue(domain[index]);
        byteLen += extendValue(range[index]);
      }
      const subHigh = high;
      const subLow = low;
      if (byteLen >= MIN_CACHED_BYTES) {
        storeCachedExtension(functionValue, byteLen, subHigh, subLow);
      }
      high = outerHigh;
      low = outerLow;
      shiftHighLowByBytes(byteLen);
      high ^= subHigh;
      low ^= subLow;
      return byteLen;
    }
    extendFunction(functionValue.domain.length);
    let length = 5;
    for (let index = 0; index < functionValue.domain.length; index++) {
      length += extendValue(functionValue.domain[index]);
      length += extendValue(functionValue.range[index]);
    }
    return length;
  }
  if (value.kind === "Interval") {
    const size = getIntervalSize(value.low, value.high);
    extendSet(size);
    const end = value.low + size;
    let length = 5;
    for (let element = value.low; element < end; element++) length += extendScalar(element);
    return length;
  }
  const set = value.kind === "Set" ? value : toFingerprintedSet(value);
  if (!isNormalizedSet(set)) setNormalized(set, true);
  const elements = set.elements;
  const count = elements.length;
  if (count === 0) {
    extendSet(0);
    return 5;
  }
  const cached = valueExtCache.get(set);
  if (cached !== undefined) {
    const byteLen = cacheSlab[cached];
    shiftHighLowByBytes(byteLen);
    high ^= cacheSlab[cached + 1];
    low ^= cacheSlab[cached + 2];
    return byteLen;
  }
  const outerHigh = high;
  const outerLow = low;
  high = 0;
  low = 0;
  extendSet(count);
  let byteLen = 5;
  for (let index = 0; index < count; index++) byteLen += extendValue(elements[index]);
  const subHigh = high;
  const subLow = low;
  if (byteLen >= MIN_CACHED_BYTES) {
    storeCachedExtension(set, byteLen, subHigh, subLow);
  }
  high = outerHigh;
  low = outerLow;
  shiftHighLowByBytes(byteLen);
  high ^= subHigh;
  low ^= subLow;
  return byteLen;
};

export const getTlcFingerprint = (state: Value[]) => {
  syncFingerprintCache();
  const outerHigh = high;
  const outerLow = low;
  high = SLICE_HIGH_0[POLYNOMIAL_BYTE];
  low = SLICE_LOW_0[POLYNOMIAL_BYTE];
  for (const value of state) extendValue(value);
  const fingerprint = (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0);
  high = outerHigh;
  low = outerLow;
  return fingerprint;
};

const getExtendedFingerprints = (count: number, extend: (position: number) => void) => {
  syncFingerprintCache();
  const fingerprints = new BigInt64Array(count);
  const words = new Int32Array(fingerprints.buffer);
  const outerHigh = high;
  const outerLow = low;
  for (let position = 0; position < count; position++) {
    high = SLICE_HIGH_0[POLYNOMIAL_BYTE];
    low = SLICE_LOW_0[POLYNOMIAL_BYTE];
    extend(position);
    words[2 * position] = low;
    words[2 * position + 1] = high;
  }
  high = outerHigh;
  low = outerLow;
  return fingerprints;
};

export const getTlcFingerprints = (states: Value[][], order: number[]) =>
  getExtendedFingerprints(states.length, (position) => {
    for (const index of order) extendValue(states[position][index]);
  });
