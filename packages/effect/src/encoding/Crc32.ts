/**
 * IEEE 802.3 CRC-32 checksum helpers for buffers and streamed bytes.
 *
 * CRC-32 detects accidental corruption and is used by formats and protocols
 * such as ZIP, gzip, PNG, AWS EventStream, and S3's `x-amz-checksum-crc32`
 * header. It is not a cryptographic hash.
 *
 * @stability unstable
 * @since 4.3.0
 */
import { littleEndian, makeTable } from "../internal/crc32.ts"

// Lookup table kept at module scope so V8 constant-folds table loads in the hot loop.
const CRC_TABLE = makeTable(0xedb88320)

/**
 * Updates a running IEEE CRC-32 checksum with the next chunk of bytes.
 *
 * **When to use**
 *
 * Use to compute a checksum incrementally across streamed or chunked byte
 * inputs without buffering the entire payload in memory.
 *
 * **Details**
 *
 * Start from `0` and pass the returned unsigned 32-bit integer as `crc` to
 * each subsequent call. Calling `update(compute(a), b)` produces the same
 * checksum as `compute` over `a` followed by `b`.
 *
 * **Example** (Checksumming a stream of byte chunks)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Crc32 } from "effect/encoding"
 *
 * const bytes = new TextEncoder().encode("123456789")
 * const program = Stream.make(bytes.subarray(0, 4), bytes.subarray(4)).pipe(
 *   Stream.runFold(() => 0, Crc32.update)
 * )
 *
 * await Effect.runPromise(program) // => 0xcbf43926
 * ```
 *
 * @see {@link compute} for one-shot checksums
 *
 * @stability unstable
 * @category checksums
 * @since 4.3.0
 */
export const update = (crc: number, bytes: Uint8Array): number => {
  const t = CRC_TABLE
  let c = ~crc
  let i = 0
  const length = bytes.length
  // Reading whole words is faster than combining bytes, but needs aligned,
  // little-endian words.
  if (littleEndian && length >= 64) {
    for (; ((bytes.byteOffset + i) & 3) !== 0; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
    const count = Math.floor((length - i) / 16) * 4
    const words = new Int32Array(bytes.buffer, bytes.byteOffset + i, count)
    for (let j = 0; j < count; j += 4) {
      const a = c ^ words[j]
      const b = words[j + 1]
      const d = words[j + 2]
      const e = words[j + 3]
      c = t[3840 + (a & 0xff)] ^ t[3584 + ((a >>> 8) & 0xff)] ^ t[3328 + ((a >>> 16) & 0xff)] ^
        t[3072 + (a >>> 24)] ^ t[2816 + (b & 0xff)] ^ t[2560 + ((b >>> 8) & 0xff)] ^
        t[2304 + ((b >>> 16) & 0xff)] ^ t[2048 + (b >>> 24)] ^ t[1792 + (d & 0xff)] ^
        t[1536 + ((d >>> 8) & 0xff)] ^ t[1280 + ((d >>> 16) & 0xff)] ^ t[1024 + (d >>> 24)] ^
        t[768 + (e & 0xff)] ^ t[512 + ((e >>> 8) & 0xff)] ^ t[256 + ((e >>> 16) & 0xff)] ^ t[e >>> 24]
    }
    i += count * 4
  } else {
    for (; i + 16 <= length; i += 16) {
      const a = c ^ (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24))
      c = t[3840 + (a & 0xff)] ^ t[3584 + ((a >>> 8) & 0xff)] ^ t[3328 + ((a >>> 16) & 0xff)] ^
        t[3072 + (a >>> 24)] ^ t[2816 + bytes[i + 4]] ^ t[2560 + bytes[i + 5]] ^ t[2304 + bytes[i + 6]] ^
        t[2048 + bytes[i + 7]] ^ t[1792 + bytes[i + 8]] ^ t[1536 + bytes[i + 9]] ^ t[1280 + bytes[i + 10]] ^
        t[1024 + bytes[i + 11]] ^ t[768 + bytes[i + 12]] ^ t[512 + bytes[i + 13]] ^ t[256 + bytes[i + 14]] ^
        t[bytes[i + 15]]
    }
  }
  for (; i < length; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}

/**
 * Computes the IEEE CRC-32 checksum of `bytes` as an unsigned 32-bit integer.
 *
 * **When to use**
 *
 * Use when the entire byte input is already in memory. For streamed or chunked
 * inputs, fold chunks with {@link update}.
 *
 * **Details**
 *
 * Equivalent to `update(0, bytes)`. Returns `0` for an empty `Uint8Array`.
 *
 * **Example** (Computing an IEEE CRC-32 checksum and S3 header)
 *
 * ```ts import.meta.vitest
 * import { Base64, Crc32 } from "effect/encoding"
 *
 * const bytes = new TextEncoder().encode("123456789")
 * const crc = Crc32.compute(bytes)
 * crc // => 0xcbf43926
 *
 * // Format as big-endian Base64 for S3 `x-amz-checksum-crc32`
 * const out = new Uint8Array(4)
 * new DataView(out.buffer).setUint32(0, crc, false)
 * Base64.encode(out) // => "y/Q5Jg=="
 * ```
 *
 * @see {@link update} for incremental checksums
 *
 * @stability unstable
 * @category checksums
 * @since 4.3.0
 */
export const compute = (bytes: Uint8Array): number => update(0, bytes)
