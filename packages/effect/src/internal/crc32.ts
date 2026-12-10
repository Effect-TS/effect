/** @internal */
export const littleEndian = (() => new Uint8Array(new Uint32Array([1]).buffer)[0] === 1)()

/**
 * Builds a slicing-by-16 lookup table (4096 entries) for a reflected 32-bit
 * CRC polynomial.
 *
 * @internal
 */
export const makeTable = (polynomial: number): Int32Array => {
  const table = new Int32Array(16 * 256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? polynomial ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  for (let n = 0; n < 256; n++) {
    let c = table[n]
    for (let k = 1; k < 16; k++) {
      c = table[c & 0xff] ^ (c >>> 8)
      table[k * 256 + n] = c
    }
  }
  return table
}
