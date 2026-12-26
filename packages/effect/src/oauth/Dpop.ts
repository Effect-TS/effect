/**
 * Demonstrating Proof of Possession (DPoP, RFC 9449) proof signers for
 * sender-constrained OAuth 2.0 and OpenID Connect tokens.
 *
 * {@link make} wraps an imported asymmetric `Jwk.PrivateKey`, derives its
 * minimal public JWK and RFC 7638 `SHA-256` thumbprint (`dpop_jkt`), and signs
 * single-use `dpop+jwt` proofs. {@link generate} generates a fresh ephemeral
 * key pair and returns a {@link Signer}.
 *
 * Pass a {@link Signer} to `OAuth.make` / `Oidc.make` (or per request) to bind
 * authorization codes and token exchanges, and use `signer.authorize` to sign
 * outgoing `HttpClientRequest` calls to DPoP-protected resource servers.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as Digest from "../crypto/Digest.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import type * as Signature from "../crypto/Signature.ts"
import * as Effect from "../Effect.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import { unwrap } from "../http/internal/urlParams.ts"
import * as Jwk from "../jose/Jwk.ts"
import * as Jws from "../jose/Jws.ts"
import * as Predicate from "../Predicate.ts"
import * as Redacted from "../Redacted.ts"
import type * as Schema from "../Schema.ts"
import * as Tracer from "../Tracer.ts"
import { fail, isValidDpopNonce, parseEndpoint, utf8 } from "./internal/utils.ts"
import * as OAuthError from "./OAuthError.ts"

const TypeId = "~effect/oauth/Dpop/Signer" as const
const methodPattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * Inputs for minting a single-use RFC 9449 `dpop+jwt` proof.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ProofOptions {
  readonly method: string
  readonly url: string
  readonly nonce?: string | undefined
  readonly accessToken?: string | Redacted.Redacted<string> | undefined
}

/**
 * Asymmetric RFC 9449 DPoP proof signer bound to a public JWK and its RFC 7638
 * `SHA-256` thumbprint.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Signer {
  readonly [TypeId]: typeof TypeId
  readonly algorithm: Jwk.AsymmetricAlgorithm
  readonly publicJwk: Jwk.PublicJwk
  readonly thumbprint: string
  /**
   * Mints a fresh single-use `dpop+jwt` proof normalizing `htu` (stripping
   * query and fragment components) and hashing `accessToken` into `ath` when
   * given.
   */
  readonly proof: (options: ProofOptions) => Effect.Effect<Redacted.Redacted<string>, OAuthError.OAuthError>
  /**
   * Attaches `Authorization: DPoP <token>` and a fresh `DPoP` proof header
   * bound to `request.method`, `request.url`, and `accessToken`.
   */
  readonly authorize: (
    request: HttpClientRequest.HttpClientRequest,
    accessToken: string | Redacted.Redacted<string>,
    options?: { readonly nonce?: string | undefined }
  ) => Effect.Effect<HttpClientRequest.HttpClientRequest, OAuthError.OAuthError>
}

/**
 * Checks whether a value is a {@link Signer}.
 *
 * @stability unstable
 * @category guards
 * @since 4.3.0
 */
export const isSigner = (u: unknown): u is Signer => Predicate.hasProperty(u, TypeId)

const dpopError = (description: string, cause?: unknown): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.ClientAuthFailed({ description, cause })
  })

const dpopFailed = (description: string, cause?: unknown) =>
  fail(new OAuthError.ClientAuthFailed({ description, cause }))

const extractPublicJwk = (jwk: Jwk.PrivateJwk | Jwk.PublicJwk): Jwk.PublicJwk => {
  switch (jwk.kty) {
    case "RSA":
      return { kty: "RSA", n: jwk.n, e: jwk.e }
    case "EC":
      return { kty: "EC", crv: jwk.crv, x: jwk.x, y: jwk.y }
    case "OKP":
      return { kty: "OKP", crv: jwk.crv, x: jwk.x }
    case "AKP":
      return { kty: "AKP", alg: jwk.alg, pub: jwk.pub }
  }
}

/**
 * Builds a {@link Signer} from an imported asymmetric `Jwk.PrivateKey`.
 *
 * **Details**
 *
 * Pass `options.publicKey` (a matching `Jwk.PublicKey` or `Jwk.PublicJwk`)
 * when using a non-extractable private key, such as a WebCrypto `CryptoKey`
 * held in IndexedDB. Otherwise, the minimal public JWK coordinates (`kty` plus
 * `n`/`e`, `crv`/`x`/`y`, `crv`/`x`, or `alg`/`pub`) are exported from
 * `privateKey` and temporary private JWK material is wiped immediately.
 * Computes the RFC 7638 `SHA-256` thumbprint and uses each caller's `Clock`
 * when signing proofs.
 *
 * **Example** (Minting a DPoP proof)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Redacted } from "effect"
 * import { Digest, SecureRandom, Signature } from "effect/crypto"
 * import { Dpop } from "effect/oauth"
 *
 * const CryptoLive = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
 *   Layer.provideMerge(SecureRandom.layerWebCrypto)
 * )
 *
 * const parts = await Effect.runPromise(
 *   Effect.gen(function*() {
 *     const signer = yield* Dpop.generate("ES256")
 *     const proof = yield* signer.proof({ method: "POST", url: "https://issuer.example/token?foo=bar" })
 *     return Redacted.value(proof).split(".").length
 *   }).pipe(Effect.provide(CryptoLive))
 * )
 * parts // => 3
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = Effect.fnUntraced(function*(
  privateKey: Jwk.PrivateKey,
  options?: {
    readonly publicKey?: Jwk.PublicKey | Jwk.PublicJwk | undefined
  }
): Effect.fn.Return<
  Signer,
  OAuthError.OAuthError,
  Signature.Signature | Digest.Digest | SecureRandom.SecureRandom
> {
  const cryptoContext = Context.omit(Tracer.ParentSpan)(
    yield* Effect.context<Signature.Signature | Digest.Digest | SecureRandom.SecureRandom>()
  ) as Context.Context<Signature.Signature | Digest.Digest | SecureRandom.SecureRandom>
  const digest = Context.get(cryptoContext, Digest.Digest)
  const random = Context.get(cryptoContext, SecureRandom.SecureRandom)

  let publicJwk: Jwk.PublicJwk
  const suppliedPublicKey = options?.publicKey
  if (suppliedPublicKey !== undefined) {
    if ("_tag" in suppliedPublicKey) {
      if (suppliedPublicKey.algorithm !== privateKey.algorithm) {
        return yield* dpopFailed(
          `DPoP public key algorithm ${suppliedPublicKey.algorithm} does not match private key algorithm ${privateKey.algorithm}`
        )
      }
      publicJwk = extractPublicJwk(suppliedPublicKey.jwk)
    } else {
      const imported = yield* Jwk.importPublic(suppliedPublicKey, privateKey.algorithm).pipe(
        Effect.mapError((cause) => dpopError("Invalid DPoP public key", cause))
      )
      publicJwk = extractPublicJwk(imported.jwk)
    }
  } else {
    const exported = yield* Jwk.exportPrivate(privateKey).pipe(
      Effect.mapError((cause) => dpopError("Could not export DPoP public key parameters", cause))
    )
    publicJwk = yield* Effect.sync(() => extractPublicJwk(Redacted.value(exported))).pipe(
      Effect.ensuring(Effect.sync(() => Redacted.wipeUnsafe(exported)))
    )
  }
  const thumbprint = yield* Jwk.thumbprint(publicJwk).pipe(
    Effect.mapError((cause) => dpopError("Could not compute DPoP JWK thumbprint", cause))
  )

  // Clear `kid` so `Jws.sign` emits only `alg`, `typ: "dpop+jwt"`, and `jwk`.
  const signingKey: Jwk.PrivateKey = {
    _tag: "PrivateKey",
    algorithm: privateKey.algorithm,
    kid: undefined,
    key: privateKey.key
  }

  const signProof = Effect.fnUntraced(function*(options: ProofOptions) {
    if (!methodPattern.test(options.method)) {
      return yield* dpopFailed("Invalid DPoP HTTP method")
    }
    const parsed = parseEndpoint(options.url)
    if (parsed === undefined) {
      return yield* dpopFailed("The DPoP target URL is not an HTTPS URL")
    }
    parsed.search = ""
    parsed.hash = ""

    if (options.nonce !== undefined && !isValidDpopNonce(options.nonce)) {
      return yield* dpopFailed("Invalid DPoP nonce")
    }

    let ath: string | undefined
    if (options.accessToken !== undefined) {
      const token = unwrap(options.accessToken)
      if (token.length === 0) return yield* dpopFailed("Invalid DPoP access token")
      const hash = yield* digest.digest(Digest.sha256, utf8(token)).pipe(
        Effect.mapError((cause) => dpopError("Could not hash access token for DPoP proof", cause))
      )
      ath = Base64Url.encode(hash)
    }

    const jti = Base64Url.encode(yield* random.randomBytes(16))
    const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000)
    const payload = utf8(
      JSON.stringify({
        jti,
        htm: options.method,
        htu: parsed.href,
        iat,
        ...(ath === undefined ? {} : { ath }),
        ...(options.nonce === undefined ? {} : { nonce: options.nonce })
      })
    )

    return yield* Jws.sign(payload, signingKey, {
      typ: "dpop+jwt",
      jwk: publicJwk as unknown as Schema.Json
    }).pipe(Effect.mapError((cause) => dpopError("Could not sign DPoP proof", cause)))
  })

  const proof: Signer["proof"] = (options) =>
    signProof(options).pipe(
      Effect.updateContext((context: Context.Context<never>) =>
        Context.add(Context.merge(cryptoContext, context), Clock.Clock, Context.get(context, Clock.Clock))
      )
    )

  return {
    [TypeId]: TypeId,
    algorithm: privateKey.algorithm,
    publicJwk,
    thumbprint,
    proof,
    authorize: Effect.fnUntraced(function*(request, accessToken, options) {
      const token = unwrap(accessToken)
      const signed = yield* proof({
        method: request.method,
        url: request.url,
        accessToken: token,
        nonce: options?.nonce
      })
      const header = Redacted.value(signed)
      Redacted.wipeUnsafe(signed)
      return request.pipe(
        HttpClientRequest.setHeader("authorization", `DPoP ${token}`),
        HttpClientRequest.setHeader("dpop", header)
      )
    })
  }
})

/**
 * Generates a fresh asymmetric key pair (`"ES256"` by default) and builds a
 * {@link Signer}.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const generate = Effect.fnUntraced(function*(
  algorithm: Jwk.AsymmetricAlgorithm = "ES256",
  options?: { readonly modulusLength?: number | undefined }
): Effect.fn.Return<
  Signer,
  OAuthError.OAuthError,
  Signature.Signature | Digest.Digest | SecureRandom.SecureRandom
> {
  const pair = yield* Jwk.generateKeyPair({
    algorithm,
    ...(options?.modulusLength === undefined ? {} : { modulusLength: options.modulusLength })
  }).pipe(Effect.mapError((cause) => dpopError(`Could not generate ${algorithm} DPoP key pair`, cause)))

  const privateKey = yield* Jwk.importPrivate(pair.privateKey, algorithm).pipe(
    Effect.ensuring(Effect.sync(() => Redacted.wipeUnsafe(pair.privateKey))),
    Effect.mapError((cause) => dpopError(`Could not import ${algorithm} DPoP private key`, cause))
  )

  return yield* make(privateKey, { publicKey: pair.publicKey })
})
