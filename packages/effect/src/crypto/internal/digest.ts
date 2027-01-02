import * as Bytes from "../../Bytes.ts"
import * as Effect from "../../Effect.ts"
import * as Sink from "../../Sink.ts"
import type { Algorithm } from "../Digest.ts"
import * as internal from "./webCrypto.ts"

/** @internal */
export const webCryptoDigest = (crypto: Crypto, algorithm: Algorithm, data: Uint8Array): Effect.Effect<Uint8Array> => {
  const implementation = algorithm.implementation
  if (implementation !== undefined) {
    return Effect.sync(() => implementation().update(data).digest())
  }
  return Effect.suspend(() => {
    const subtle = crypto?.subtle
    if (subtle === undefined) return Effect.die(internal.subtleUnavailable())
    return Effect.promise(async () => new Uint8Array(await subtle.digest(algorithm.name, data as BufferSource)))
  })
}

/** @internal */
export const webCryptoSink = (crypto: Crypto, algorithm: Algorithm): Sink.Sink<Uint8Array, Uint8Array> => {
  const implementation = algorithm.implementation
  if (implementation !== undefined) {
    return Sink.map(
      Sink.reduce(implementation, (hasher, chunk: Uint8Array) => hasher.update(chunk)),
      (hasher) => hasher.digest()
    )
  }
  // `crypto.subtle` has no incremental digest.
  return Sink.mapEffect(
    Sink.collect<Uint8Array>(),
    (chunks) => webCryptoDigest(crypto, algorithm, Bytes.concat(chunks))
  )
}
