/**
 * Stable 32-bit and 64-bit FNV-1a hashes for strings and bytes.
 *
 * Use these synchronous hashes for persisted names, deterministic ids, and
 * bucket indexes. The output for a given input and seed is the same on every
 * platform and never changes between Effect versions. The `unstable` tag covers
 * only the shape of the API, not the hash values.
 *
 * FNV-1a is not a cryptographic hash. Do not use it for security, or where
 * untrusted input could be chosen to cause collisions.
 *
 * @stability unstable
 * @since 4.2.2
 */

const encoder = new TextEncoder()

const toBytes = (input: string | Uint8Array): Uint8Array => typeof input === "string" ? encoder.encode(input) : input

/**
 * Computes the 32-bit FNV-1a hash of a string or bytes as an unsigned integer.
 *
 * **When to use**
 *
 * Use when a compact number is enough and collisions are acceptable, such as
 * choosing a bucket.
 *
 * **Details**
 *
 * - The hash for a given input and seed is the same on every platform and never
 *   changes between Effect versions. The `unstable` tag covers only the shape of
 *   the API.
 * - Strings are hashed as UTF-8, without Unicode normalization.
 * - `seed` is the initial hash state, truncated to 32 bits. It defaults to the
 *   standard FNV offset basis, `0x811c9dc5`.
 * - Passing a previous hash as `seed` continues it, so chunked input can be
 *   hashed incrementally. Bytes can be split anywhere, but strings must not be
 *   split inside a surrogate pair.
 *
 * **Gotchas**
 *
 * - This is not a cryptographic hash. Do not use it for security, or where
 *   untrusted input could be chosen to cause collisions.
 * - Among 10,000 distinct inputs there is about a 1% chance of a collision.
 * - Lone surrogates are encoded as U+FFFD, so strings that differ only in lone
 *   surrogates have the same hash.
 *
 * **Example** (Hashing to 32 bits)
 *
 * ```ts import.meta.vitest
 * import { Fnv1a } from "effect/encoding"
 *
 * Fnv1a.hash32("foobar") // => 0xbf9cf968
 *
 * // Continue from a previous hash
 * Fnv1a.hash32("bar", Fnv1a.hash32("foo")) // => 0xbf9cf968
 *
 * // Pad to 8 digits for fixed-width hex
 * Fnv1a.hash32("foobar", 0x01000193).toString(16).padStart(8, "0") // => "1e622b02"
 * ```
 *
 * @see {@link hash64} for a wider hash with far fewer collisions
 *
 * @stability unstable
 * @category hashing
 * @since 4.2.2
 */
export const hash32 = (input: string | Uint8Array, seed: number = 0x811c9dc5): number => {
  const bytes = toBytes(input)
  let hash = seed
  for (let i = 0; i < bytes.length; i++) {
    hash = Math.imul(hash ^ bytes[i], 0x01000193)
  }
  return hash >>> 0
}

const offsetBasis64 = BigInt("0xcbf29ce484222325")
const prime64 = BigInt("0x100000001b3")

/**
 * Computes the 64-bit FNV-1a hash of a string or bytes as an unsigned bigint.
 *
 * **When to use**
 *
 * Use to derive persisted names and ids, where a 32-bit hash would collide too
 * often.
 *
 * **Details**
 *
 * - The hash for a given input and seed is the same on every platform and never
 *   changes between Effect versions. The `unstable` tag covers only the shape of
 *   the API.
 * - Strings are hashed as UTF-8, without Unicode normalization.
 * - `seed` is the initial hash state, truncated to 64 bits. It defaults to the
 *   standard FNV offset basis, `0xcbf29ce484222325n`.
 * - Passing a previous hash as `seed` continues it, so chunked input can be
 *   hashed incrementally. Bytes can be split anywhere, but strings must not be
 *   split inside a surrogate pair.
 *
 * **Gotchas**
 *
 * - This is not a cryptographic hash. Do not use it for security, or where
 *   untrusted input could be chosen to cause collisions.
 * - Lone surrogates are encoded as U+FFFD, so strings that differ only in lone
 *   surrogates have the same hash.
 *
 * **Example** (Hashing to 64 bits)
 *
 * ```ts import.meta.vitest
 * import { Fnv1a } from "effect/encoding"
 *
 * Fnv1a.hash64("foobar") // => 0x85944171f73967e8n
 *
 * // Pad to 16 digits for fixed-width hex
 * Fnv1a.hash64("foobar").toString(16).padStart(16, "0") // => "85944171f73967e8"
 * ```
 *
 * @see {@link hash32} for a faster hash that returns a number
 *
 * @stability unstable
 * @category hashing
 * @since 4.2.2
 */
export const hash64 = (input: string | Uint8Array, seed: bigint = offsetBasis64): bigint => {
  const bytes = toBytes(input)
  let hash = BigInt.asUintN(64, seed)
  for (let i = 0; i < bytes.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(bytes[i])) * prime64)
  }
  return hash
}
