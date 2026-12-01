/**
 * Proof Key for Code Exchange (PKCE, RFC 7636) using the `S256` challenge
 * method.
 *
 * `generate` mints a 256-bit verifier and its SHA-256 base64url challenge.
 * `challenge` derives the `S256` challenge for an existing verifier.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Digest from "../crypto/Digest.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as Effect from "../Effect.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as V from "./internal/validation.ts"
import type * as OAuthError from "./OAuthError.ts"

const utf8Encoder = new TextEncoder()
const VerifierString = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~-]{43,128}$/))
const isVerifierString = Schema.is(VerifierString)

/**
 * Schema for an RFC 7636 PKCE code verifier (43 to 128 unreserved characters),
 * decoded into a `Redacted<string>`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Verifier: Schema.RedactedFromValue<Schema.String> = Schema.RedactedFromValue(VerifierString)

/**
 * An RFC 7636 PKCE code verifier kept in `Redacted<string>`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type Verifier = typeof Verifier.Type

/**
 * Schema for an RFC 7636 `S256` PKCE code challenge (43 unpadded base64url
 * characters).
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Challenge: Schema.String = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)
)

/**
 * An RFC 7636 `S256` PKCE code challenge.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type Challenge = typeof Challenge.Type

/**
 * A generated PKCE verifier and its derived `S256` challenge.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Pair {
  readonly verifier: Redacted.Redacted<string>
  readonly challenge: string
}

/**
 * Generates a 256-bit PKCE verifier and its `S256` challenge.
 *
 * **Example** (Generating a PKCE verifier and matching challenge)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer } from "effect"
 * import { Digest, SecureRandom } from "effect/crypto"
 * import { Pkce } from "effect/oauth"
 *
 * const layer = Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto)
 *
 * const matches = await Effect.runPromise(Effect.gen(function*() {
 *   const pair = yield* Pkce.generate
 *   const derived = yield* Pkce.challenge(pair.verifier)
 *   return derived === pair.challenge
 * }).pipe(Effect.provide(layer)))
 * matches // => true
 * ```
 *
 * @stability unstable
 * @category pkce
 * @since 4.2.0
 */
export const generate: Effect.Effect<Pair, never, Digest.Digest | SecureRandom.SecureRandom> = Effect.gen(function*() {
  const random = yield* SecureRandom.SecureRandom
  const digest = yield* Digest.Digest
  const bytes = yield* random.randomBytes(32)
  const raw = Base64Url.encode(bytes)
  const hashed = yield* digest.digest(Digest.sha256, utf8Encoder.encode(raw))

  return {
    verifier: Redacted.make(raw),
    challenge: Base64Url.encode(hashed)
  }
})

/**
 * Derives the RFC 7636 `S256` code challenge for a PKCE verifier.
 *
 * **Details**
 *
 * Fails with `OAuthError` (`InvalidArgument`) when the verifier is wiped or
 * does not match the RFC 7636 verifier grammar.
 *
 * **Example** (Deriving an RFC 7636 S256 challenge)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Digest } from "effect/crypto"
 * import { Pkce } from "effect/oauth"
 *
 * const derived = await Effect.runPromise(
 *   Pkce.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk").pipe(
 *     Effect.provide(Digest.layerWebCrypto)
 *   )
 * )
 * derived // => "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
 * ```
 *
 * @stability unstable
 * @category pkce
 * @since 4.2.0
 */
export const challenge = Effect.fnUntraced(function*(
  verifier: string | Redacted.Redacted<string>
): Effect.fn.Return<string, OAuthError.OAuthError, Digest.Digest> {
  const raw = yield* V.revealString(
    verifier,
    () => V.invalidArgument("PKCE verifier is unavailable")
  )

  if (!isVerifierString(raw)) {
    return yield* V.invalidArgument("PKCE verifier must be 43 to 128 unreserved RFC 7636 characters")
  }

  const digest = yield* Digest.Digest
  const bytes = yield* digest.digest(Digest.sha256, utf8Encoder.encode(raw))

  return Base64Url.encode(bytes)
})
