const SHIFTS = new Int32Array([7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]);

const CONSTANTS = Int32Array.from({ length: 64 }, (_value, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32),
);

const TEXT_ENCODER = new TextEncoder();
const HEX = "0123456789abcdef";

const rotate = (value: number, count: number) => (value << count) | (value >>> (32 - count));

const encodeUtf8 = (text: string): Uint8Array => {
  const length = text.length;
  const ascii = new Uint8Array(length);
  for (let index = 0; index < length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 128) return TEXT_ENCODER.encode(text);
    ascii[index] = code;
  }
  return ascii;
};

export const getMd5 = (text: string): string => {
  const message = encodeUtf8(text);
  const msgLen = message.length;
  const length = ((msgLen + 9 + 63) >> 6) << 6;
  const bytes = new Uint8Array(length);
  bytes.set(message);
  bytes[msgLen] = 0x80;
  const bitLenLow = (msgLen * 8) >>> 0;
  const bitLenHigh = Math.floor(msgLen / 0x20000000);
  bytes[length - 8] = bitLenLow & 0xff;
  bytes[length - 7] = (bitLenLow >>> 8) & 0xff;
  bytes[length - 6] = (bitLenLow >>> 16) & 0xff;
  bytes[length - 5] = (bitLenLow >>> 24) & 0xff;
  bytes[length - 4] = bitLenHigh & 0xff;
  bytes[length - 3] = (bitLenHigh >>> 8) & 0xff;
  bytes[length - 2] = (bitLenHigh >>> 16) & 0xff;
  bytes[length - 1] = (bitLenHigh >>> 24) & 0xff;
  let state0 = 0x67452301;
  let state1 = 0xefcdab89 | 0;
  let state2 = 0x98badcfe | 0;
  let state3 = 0x10325476;
  const words = new Int32Array(16);
  for (let offset = 0; offset < length; offset += 64) {
    for (let index = 0; index < 16; index++) {
      const base = offset + (index << 2);
      words[index] =
        bytes[base] | (bytes[base + 1] << 8) | (bytes[base + 2] << 16) | (bytes[base + 3] << 24);
    }
    let a = state0;
    let b = state1;
    let c = state2;
    let d = state3;
    for (let index = 0; index < 64; index++) {
      let mixed: number;
      let word: number;
      if (index < 16) {
        mixed = (b & c) | (~b & d);
        word = index;
      } else if (index < 32) {
        mixed = (d & b) | (~d & c);
        word = (5 * index + 1) & 15;
      } else if (index < 48) {
        mixed = b ^ c ^ d;
        word = (3 * index + 5) & 15;
      } else {
        mixed = c ^ (b | ~d);
        word = (7 * index) & 15;
      }
      const sum = (a + mixed + CONSTANTS[index] + words[word]) | 0;
      const next = (b + rotate(sum, SHIFTS[((index >> 4) << 2) | (index & 3)])) | 0;
      a = d;
      d = c;
      c = b;
      b = next;
    }
    state0 = (state0 + a) | 0;
    state1 = (state1 + b) | 0;
    state2 = (state2 + c) | 0;
    state3 = (state3 + d) | 0;
  }
  const toHex = (word: number) =>
    HEX[(word >>> 4) & 15] +
    HEX[word & 15] +
    HEX[(word >>> 12) & 15] +
    HEX[(word >>> 8) & 15] +
    HEX[(word >>> 20) & 15] +
    HEX[(word >>> 16) & 15] +
    HEX[(word >>> 28) & 15] +
    HEX[(word >>> 24) & 15];
  return toHex(state0) + toHex(state1) + toHex(state2) + toHex(state3);
};
