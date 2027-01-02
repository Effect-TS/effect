/**
 * Message digests: MD5, SHA-1, SHA-256, SHA-384, and SHA-512.
 *
 * The {@link Digest} service computes digests and lowercase hex strings, and
 * its `sink` computes the digest of a stream.
 * Provide {@link layerWebCrypto} to run it on the `WebCrypto` reference,
 * or mock the service with `Layer.mock`.
 *
 * {@link digestSync} and {@link makeHasher} hash without the service, for
 * algorithms with a TypeScript implementation. Only {@link md5} has one.
 *
 * MD5 runs a pure TypeScript implementation vendored from `@noble/hashes`
 * 2.4.0, because WebCrypto does not provide it. Whether the `@noble/hashes`
 * audit covers its MD5 code has not been confirmed. The SHA algorithms run on
 * `crypto.subtle`.
 *
 * Output is stable byte for byte, so digests can be persisted.
 *
 * **Gotchas**
 *
 * MD5 and SHA-1 are broken for collision resistance. Use them only for
 * interoperability with existing protocols and checksums.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Hex from "../encoding/Hex.ts"
import * as Layer from "../Layer.ts"
import type * as Sink from "../Sink.ts"
import { webCryptoDigest, webCryptoSink } from "./internal/digest.ts"
import * as Md5 from "./internal/md5.ts"
import { WebCrypto } from "./WebCrypto.ts"

/**
 * Mutable state that hashes bytes chunk by chunk, created with
 * {@link makeHasher}.
 *
 * **Gotchas**
 *
 * `digest` does not reset the hasher. Updating it afterwards continues the same
 * input, so create a new hasher for each separate input.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Hasher {
  /**
   * Adds `data` to the input and returns this same hasher.
   */
  readonly update: (data: Uint8Array) => Hasher
  /**
   * Computes the digest of all bytes added so far, in a new array.
   */
  readonly digest: () => Uint8Array
}

/**
 * A digest algorithm, such as {@link sha256}.
 *
 * **Details**
 *
 * `name` is the WebCrypto algorithm name. `implementation` creates a pure
 * TypeScript hasher for algorithms that WebCrypto does not provide, which a
 * layer uses when it has no native mapping for `name`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Algorithm {
  readonly name: "MD5" | "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512"
  readonly outputLength: number
  readonly implementation: (() => Hasher) | undefined
}

/**
 * A digest algorithm with a TypeScript implementation, such as {@link md5}.
 *
 * **When to use**
 *
 * Use to accept only algorithms that work with {@link digestSync} and
 * {@link makeHasher}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SyncAlgorithm extends Algorithm {
  readonly implementation: () => Hasher
}

/**
 * MD5 (RFC 1321), with a 16-byte output.
 *
 * **Gotchas**
 *
 * MD5 is broken for collision resistance. Use it only for interoperability
 * with existing protocols and checksums.
 *
 * @stability unstable
 * @category algorithms
 * @since 4.0.0
 */
export const md5: SyncAlgorithm = { name: "MD5", outputLength: 16, implementation: Md5.makeMd5 }

/**
 * SHA-1, with a 20-byte output.
 *
 * **Gotchas**
 *
 * SHA-1 is broken for collision resistance. Use it only for interoperability
 * with existing protocols.
 *
 * @stability unstable
 * @category algorithms
 * @since 4.0.0
 */
export const sha1: Algorithm = { name: "SHA-1", outputLength: 20, implementation: undefined }

/**
 * SHA-256, with a 32-byte output.
 *
 * @stability unstable
 * @category algorithms
 * @since 4.0.0
 */
export const sha256: Algorithm = { name: "SHA-256", outputLength: 32, implementation: undefined }

/**
 * SHA-384, with a 48-byte output.
 *
 * @stability unstable
 * @category algorithms
 * @since 4.0.0
 */
export const sha384: Algorithm = { name: "SHA-384", outputLength: 48, implementation: undefined }

/**
 * SHA-512, with a 64-byte output.
 *
 * @stability unstable
 * @category algorithms
 * @since 4.0.0
 */
export const sha512: Algorithm = { name: "SHA-512", outputLength: 64, implementation: undefined }

/**
 * Converts a hash name to an algorithm-name suffix: `"SHA-256"` to `"Sha256"`.
 *
 * @internal
 */
export const nameSuffix = (hash: Algorithm): string =>
  hash.name.charAt(0) + hash.name.slice(1).toLowerCase().replace("-", "")

/**
 * Creates a hasher that computes a digest from chunks of input.
 *
 * **When to use**
 *
 * Use to hash a stream or other chunked input without buffering all of it.
 *
 * **Details**
 *
 * The hasher always runs the TypeScript implementation, even when the platform
 * has a faster native one.
 *
 * **Example** (Hashing a stream with MD5)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Digest } from "effect/crypto"
 * import { Hex } from "effect/encoding"
 *
 * const encoder = new TextEncoder()
 * const body = Stream.make(encoder.encode("a"), encoder.encode("bc"))
 *
 * const program = Stream.runFold(
 *   body,
 *   () => Digest.makeHasher(Digest.md5),
 *   (hasher, chunk) => hasher.update(chunk)
 * ).pipe(Effect.map((hasher) => Hex.encode(hasher.digest())))
 *
 * await Effect.runPromise(program) // => "900150983cd24fb0d6963f7d28e17f72"
 * ```
 *
 * @see {@link digestSync} for input that is already in memory
 * @see {@link Digest} for hashing a stream with any algorithm, using its `sink`
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const makeHasher = (algorithm: SyncAlgorithm): Hasher => algorithm.implementation()

/**
 * Computes the digest of `data` synchronously, without the `Digest` service.
 *
 * **When to use**
 *
 * Use to compute a digest in code that cannot run an Effect.
 *
 * @see {@link makeHasher} for input that arrives in chunks
 *
 * @stability unstable
 * @category hashing
 * @since 4.3.0
 */
export const digestSync = (algorithm: SyncAlgorithm, data: Uint8Array): Uint8Array =>
  makeHasher(algorithm).update(data).digest()

/**
 * Service that computes message digests.
 *
 * **Example** (Hashing with SHA-256)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Digest } from "effect/crypto"
 *
 * const program = Effect.gen(function*() {
 *   const digest = yield* Digest.Digest
 *   return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode("abc"))
 * })
 *
 * const hex = await Effect.runPromise(program.pipe(Effect.provide(Digest.layerWebCrypto)))
 * hex.length // => 64
 * ```
 *
 * **Example** (Hashing a stream)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Digest } from "effect/crypto"
 * import { Hex } from "effect/encoding"
 *
 * const encoder = new TextEncoder()
 * const body = Stream.make(encoder.encode("a"), encoder.encode("bc"))
 *
 * const program = Effect.gen(function*() {
 *   const digest = yield* Digest.Digest
 *   return yield* Stream.run(body, digest.sink(Digest.sha1))
 * })
 *
 * const hash = await Effect.runPromise(program.pipe(Effect.provide(Digest.layerWebCrypto)))
 * Hex.encode(hash) // => "a9993e364706816aba3e25717850c26c9cd0d89d"
 * ```
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export class Digest extends Context.Service<Digest, {
  /**
   * Computes the digest of `data`.
   */
  readonly digest: (algorithm: Algorithm, data: Uint8Array) => Effect.Effect<Uint8Array>
  /**
   * Computes the digest of `data` as lowercase hex.
   */
  readonly digestHex: (algorithm: Algorithm, data: Uint8Array) => Effect.Effect<string>
  /**
   * Creates a sink that computes the digest of all bytes it receives.
   *
   * **Gotchas**
   *
   * Memory use depends on the layer. The Node.js, Bun, and Deno layers hash each
   * chunk as it arrives. {@link layerWebCrypto} does so only for MD5, and holds
   * the whole input in memory for the SHA algorithms.
   */
  readonly sink: (algorithm: Algorithm) => Sink.Sink<Uint8Array, Uint8Array>
}>()("effect/crypto/Digest") {}

/**
 * Layer that provides `Digest` on the `WebCrypto` reference.
 *
 * **When to use**
 *
 * Use when the runtime has no platform crypto layer, such as Workers. On Node.js,
 * Bun, and Deno, prefer `NodeCrypto.layerDigest`, `BunCrypto.layerDigest`, and
 * `DenoCrypto.layerDigest`, which run on `node:crypto`.
 *
 * **Details**
 *
 * The SHA algorithms run on `crypto.subtle`, and MD5 on the pure TypeScript
 * implementation. Without `crypto.subtle`, the layer still builds and MD5
 * keeps working, but SHA digests die.
 *
 * **Gotchas**
 *
 * `crypto.subtle` cannot hash incrementally, so `sink` holds the whole input in
 * memory for the SHA algorithms. MD5 hashes each chunk as it arrives.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerWebCrypto: Layer.Layer<Digest> = Layer.effect(
  Digest,
  WebCrypto.use((crypto) =>
    Effect.succeed({
      digest: (algorithm, data) => webCryptoDigest(crypto, algorithm, data),
      digestHex: (algorithm, data) => Effect.map(webCryptoDigest(crypto, algorithm, data), Hex.encode),
      sink: (algorithm) => webCryptoSink(crypto, algorithm)
    })
  )
)
