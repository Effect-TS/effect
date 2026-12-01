/**
 * OpenID Connect ID-token verification and UserInfo retrieval.
 *
 * {@link verify} validates an ID token against a known verification key with
 * zero discovery or HTTP dependencies. {@link verifyWithKeySet} resolves an
 * asymmetric public key from `Jwks.Jwks`. {@link Verifier} binds verification
 * policy to `Discovery` and either an explicit `Jwks.Jwks` ({@link makeVerifier}
 * / {@link layerVerifier}) or a lazy, scoped remote key set
 * ({@link makeVerifierRemote} / {@link layerVerifierRemote}).
 * {@link fetchUserInfo} queries an explicit or discovered UserInfo endpoint
 * with optional OIDC Core §5.3.2 subject matching and schema claim decoding.
 *
 * **Gotchas**
 *
 * `clockTolerance` defaults to `"30 seconds"`. `typ` header validation runs
 * immediately after signature verification and before `exp` or claim checks,
 * accepting omitted `typ` or `"JWT"` / `"application/jwt"` by default.
 * Remote JWKS resolution requires HTTPS unless the configured issuer is itself
 * an HTTP loopback URL.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as Digest from "../crypto/Digest.ts"
import * as Mac from "../crypto/Mac.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as Signature from "../crypto/Signature.ts"
import * as DateTime from "../DateTime.ts"
import * as Deferred from "../Deferred.ts"
import type * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as Exit from "../Exit.ts"
import * as HttpClient from "../http/HttpClient.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import * as JoseError from "../jose/JoseError.ts"
import * as Jwk from "../jose/Jwk.ts"
import * as Jwks from "../jose/Jwks.ts"
import * as Jws from "../jose/Jws.ts"
import * as Layer from "../Layer.ts"
import * as Predicate from "../Predicate.ts"
import * as Redacted from "../Redacted.ts"
import * as Result from "../Result.ts"
import * as Schema from "../Schema.ts"
import * as Scope from "../Scope.ts"
import * as Discovery from "./Discovery.ts"
import * as Transport from "./internal/transport.ts"
import * as V from "./internal/validation.ts"
import * as OAuth from "./OAuth.ts"
import * as OAuthError from "./OAuthError.ts"
import * as Pkce from "./Pkce.ts"

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder("utf-8", { fatal: true })

/**
 * Schema for OpenID Connect Core 1.0 §5.1 standard profile, email, address,
 * and phone claims. Pass this (or a custom schema) via `options.claims` to
 * {@link verify}, {@link verifyWithKeySet}, {@link Verifier}, or
 * {@link fetchUserInfo}.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const StandardClaims = Schema.Struct({
  sub: Schema.String,
  name: Schema.optionalKey(Schema.String),
  given_name: Schema.optionalKey(Schema.String),
  family_name: Schema.optionalKey(Schema.String),
  middle_name: Schema.optionalKey(Schema.String),
  nickname: Schema.optionalKey(Schema.String),
  preferred_username: Schema.optionalKey(Schema.String),
  profile: Schema.optionalKey(Schema.String),
  picture: Schema.optionalKey(Schema.String),
  website: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  email_verified: Schema.optionalKey(Schema.Boolean),
  gender: Schema.optionalKey(Schema.String),
  birthdate: Schema.optionalKey(Schema.String),
  zoneinfo: Schema.optionalKey(Schema.String),
  locale: Schema.optionalKey(Schema.String),
  phone_number: Schema.optionalKey(Schema.String),
  phone_number_verified: Schema.optionalKey(Schema.Boolean),
  address: Schema.optionalKey(
    Schema.Struct({
      formatted: Schema.optionalKey(Schema.String),
      street_address: Schema.optionalKey(Schema.String),
      locality: Schema.optionalKey(Schema.String),
      region: Schema.optionalKey(Schema.String),
      postal_code: Schema.optionalKey(Schema.String),
      country: Schema.optionalKey(Schema.String)
    })
  ),
  updated_at: Schema.optionalKey(Schema.Finite)
})

/**
 * OpenID Connect Core 1.0 §5.1 standard claims.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type StandardClaims = typeof StandardClaims.Type

/**
 * Custom issuer verification policy invoked after signature and registered-claim
 * decoding. Use this for multi-tenant issuers such as Microsoft Entra `{tenantid}`
 * templates or per-key issuer authority checks.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type IssuerPolicy = (input: {
  readonly configuredIssuer: string
  readonly tokenIssuer: string
  readonly claims: Readonly<Record<string, Schema.Json>>
  readonly signingKey?: Jwk.PublicKey | undefined
}) => Effect.Effect<void, OAuthError.OAuthError>

/**
 * Relying-party ID-token verification policy shared across {@link verify},
 * {@link verifyWithKeySet}, and {@link Verifier}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface PolicyOptions {
  /**
   * Primary relying-party client identifier.
   */
  readonly clientId: string
  /**
   * Additional client identifiers belonging to this relying party (for example
   * multiple native app bundle IDs). A token's `aud` must contain at least one
   * relying-party client ID, and any present `azp` must be one of them.
   */
  readonly alternativeClientIds?: ReadonlyArray<string> | undefined
  /**
   * Additional trusted co-audiences permitted alongside a relying-party client ID
   * in a multi-audience `aud` array.
   */
  readonly additionalTrustedAudiences?: ReadonlyArray<string> | undefined
  /**
   * Require `azp` whenever `aud` contains more than one entry. Defaults to `true`.
   */
  readonly requireAzpForMultipleAudiences?: boolean | undefined
  /**
   * Allowed clock skew for `exp`, `nbf`, `iat`, `auth_time`, and `requestedAt`.
   * Defaults to `"30 seconds"`.
   */
  readonly clockTolerance?: Duration.Input | undefined
  /**
   * Permitted protected-header `typ` values (normalized case-insensitively with
   * RFC 7515 `application/` media-type defaulting). Defaults to `["JWT"]`.
   */
  readonly allowedTyp?: ReadonlyArray<string> | undefined
  /**
   * Reject ID tokens that omit the protected-header `typ` parameter.
   * Defaults to `false`.
   */
  readonly requireTyp?: boolean | undefined
  /**
   * Maximum compact ID-token length in characters. Defaults to `65536`.
   */
  readonly maxTokenLength?: number | undefined
  /**
   * Custom issuer validation policy. Defaults to exact equality between
   * `tokenIssuer` and `configuredIssuer`.
   */
  readonly issuerPolicy?: IssuerPolicy | undefined
}

/**
 * Per-verification inputs binding an ID token to an authorization ceremony,
 * refresh continuation, companion tokens, or optional claims schema.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface VerifyOptions<S extends Schema.Constraint = never> {
  /**
   * Optional `Schema` used to decode the authenticated claims payload (for
   * example {@link StandardClaims}). When omitted, `claims` contains the raw
   * JSON claims object.
   */
  readonly claims?: S | undefined
  /**
   * Expected `nonce` claim. When omitted on an initial flow, any present
   * `nonce` claim is rejected.
   */
  readonly nonce?: string | Redacted.Redacted<string> | undefined
  /**
   * Requested `max_age` freshness bound. Must be a non-negative whole-second
   * duration. Skipped when `previous` is provided.
   */
  readonly maxAge?: Duration.Input | undefined
  /**
   * Instant the authorization request was initiated, used to anchor `max_age`
   * checks so interactive login duration does not falsely trip `max_age=0`.
   */
  readonly requestedAt?: DateTime.Utc | undefined
  /**
   * Access token returned alongside the ID token, verified against `at_hash`
   * when both are present.
   */
  readonly accessToken?: string | Redacted.Redacted<string> | undefined
  /**
   * Authorization code associated with the ID token, verified against `c_hash`
   * when both are present.
   */
  readonly code?: string | Redacted.Redacted<string> | undefined
  /**
   * Require both `code` and the token's `c_hash` claim (for Hybrid or front-channel
   * ID tokens). Defaults to `false`.
   */
  readonly requireCodeHash?: boolean | undefined
  /**
   * Continuity expectations for an ID token returned by a refresh-token grant
   * (OIDC Core §12.2). Accepts a previous {@link VerifiedIdToken} directly.
   */
  readonly previous?:
    | {
      readonly subject: string
      readonly issuer: string
      readonly audience: string | ReadonlyArray<string>
      readonly nonce?: string | Redacted.Redacted<string> | undefined
      readonly authenticatedAt?: DateTime.Utc | undefined
    }
    | undefined
}

/**
 * Verified ID-token identity, decoded claims, authenticated header, and
 * unmutated authentication instant (`authenticatedAt`).
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface VerifiedIdToken<A = Readonly<Record<string, Schema.Json>>> {
  readonly subject: string
  readonly issuer: string
  readonly audience: ReadonlyArray<string>
  readonly claims: Redacted.Redacted<A>
  readonly protectedHeader: Jws.ProtectedHeader
  readonly authenticatedAt?: DateTime.Utc | undefined
}

/**
 * Options for {@link makeVerifier}, {@link layerVerifier},
 * {@link makeVerifierRemote}, and {@link layerVerifierRemote}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface VerifierOptions extends PolicyOptions {
  /**
   * Permitted asymmetric JWS algorithms. Defaults to all asymmetric JWK
   * algorithms supported by `effect/jose`, intersected with
   * `id_token_signing_alg_values_supported` when advertised by discovery.
   */
  readonly algorithms?: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
}

/**
 * OpenID Connect ID-token verifier service bound to `Discovery` and a
 * verification key source.
 *
 * @stability unstable
 * @category services
 * @since 4.2.0
 */
export class Verifier extends Context.Service<
  Verifier,
  {
    readonly verify: {
      <S extends Schema.Constraint>(
        idToken: string | Redacted.Redacted<string>,
        options: VerifyOptions<S> & { readonly claims: S }
      ): Effect.Effect<VerifiedIdToken<S["Type"]>, OAuthError.OAuthError, S["DecodingServices"]>
      (
        idToken: string | Redacted.Redacted<string>,
        options?: VerifyOptions
      ): Effect.Effect<VerifiedIdToken, OAuthError.OAuthError>
    }
    readonly verifyTransaction: {
      <S extends Schema.Constraint>(
        tokens: {
          readonly idToken?: string | Redacted.Redacted<string> | undefined
          readonly accessToken?: string | Redacted.Redacted<string> | undefined
        },
        transaction: {
          readonly issuer?: string | undefined
          readonly clientId: string
          readonly requestedAt: DateTime.Utc
          readonly nonce?: string | Redacted.Redacted<string> | undefined
          readonly maxAge?: Duration.Input | undefined
        },
        options: {
          readonly claims: S
          readonly code?: string | Redacted.Redacted<string> | undefined
          readonly requireCodeHash?: boolean | undefined
        }
      ): Effect.Effect<VerifiedIdToken<S["Type"]>, OAuthError.OAuthError, S["DecodingServices"]>
      (
        tokens: {
          readonly idToken?: string | Redacted.Redacted<string> | undefined
          readonly accessToken?: string | Redacted.Redacted<string> | undefined
        },
        transaction: {
          readonly issuer?: string | undefined
          readonly clientId: string
          readonly requestedAt: DateTime.Utc
          readonly nonce?: string | Redacted.Redacted<string> | undefined
          readonly maxAge?: Duration.Input | undefined
        },
        options?: {
          readonly code?: string | Redacted.Redacted<string> | undefined
          readonly requireCodeHash?: boolean | undefined
        }
      ): Effect.Effect<VerifiedIdToken, OAuthError.OAuthError>
    }
  }
>()("effect/oauth/Oidc/Verifier") {}

const defaultAsymmetricAlgorithms: ReadonlyArray<Jwk.AsymmetricAlgorithm> = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA"
]

const isAsymmetricAlgorithm = Schema.is(Jwk.AsymmetricAlgorithm)

const IdClaims = Schema.Struct({
  iss: V.text(2048),
  sub: V.text(1024),
  aud: Schema.Union([
    V.text(1024),
    Schema.Array(V.text(1024)).check(Schema.isMinLength(1), Schema.isMaxLength(64))
  ]),
  azp: Schema.optionalKey(V.text(1024)),
  exp: V.NumericDate,
  iat: V.NumericDate,
  nbf: Schema.optionalKey(V.NumericDate),
  auth_time: Schema.optionalKey(V.NumericDate),
  nonce: Schema.optionalKey(V.text(4096)),
  at_hash: Schema.optionalKey(V.text(128)),
  c_hash: Schema.optionalKey(V.text(128))
})

interface ParsedPolicy {
  readonly rpClientIds: ReadonlySet<string>
  readonly trustedAudiences: ReadonlySet<string>
  readonly requireAzpForMultipleAudiences: boolean
  readonly clockToleranceMillis: number
  readonly allowedTyp: ReadonlySet<string>
  readonly requireTyp: boolean
  readonly maxTokenLength: number
  readonly issuerPolicy: IssuerPolicy | undefined
}

interface ParsedVerifyInput {
  readonly claimsSchema: Schema.Constraint | undefined
  readonly nonce: string | undefined
  readonly maxAgeSeconds: number | undefined
  readonly requestedAtMillis: number | undefined
  readonly accessToken: string | undefined
  readonly code: string | undefined
  readonly requireCodeHash: boolean
  readonly previous:
    | {
      readonly subject: string
      readonly issuer: string
      readonly audience: ReadonlyArray<string>
      readonly nonce: string | undefined
      readonly authenticatedAtMillis: number | undefined
    }
    | undefined
}

const tokenFailed = (
  reason: OAuthError.TokenVerificationFailed["reason"],
  cause?: unknown
): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.TokenVerificationFailed({
      reason,
      ...(cause === undefined ? {} : { cause })
    })
  })

const jwksTransportFailed = (description: string, cause?: unknown): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.TransportFailed({
      endpoint: "jwks",
      description,
      ...(cause === undefined ? {} : { cause })
    })
  })

const mediaTypeToken = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u

const normalizeMediaType = (value: string): string | undefined => {
  const lower = value.toLowerCase()
  const slash = lower.indexOf("/")

  if (slash === -1) {
    return mediaTypeToken.test(lower) ? `application/${lower}` : undefined
  }

  const type = lower.slice(0, slash)
  const subtype = lower.slice(slash + 1)

  return mediaTypeToken.test(type) && mediaTypeToken.test(subtype)
    ? `${type}/${subtype}`
    : undefined
}

const isCanonicalBase64Url = (segment: string): boolean => {
  if (segment.length === 0 || /[^A-Za-z0-9_-]/u.test(segment)) return false
  const remainder = segment.length % 4
  const last = segment.charAt(segment.length - 1)

  return (
    remainder === 0 ||
    (remainder === 2 ? "AQgw".includes(last) : remainder === 3 && "AEIMQUYcgkosw048".includes(last))
  )
}

const decodeHashBytes = (value: string, expectedLength: number): Uint8Array | undefined => {
  if (!isCanonicalBase64Url(value)) return undefined
  const decoded = Base64Url.decode(value)

  return Result.isSuccess(decoded) && decoded.success.length === expectedLength
    ? decoded.success
    : undefined
}

const constantTimeEqual = (left: string, right: string): boolean =>
  V.isWellFormedUnicode(left) &&
  V.isWellFormedUnicode(right) &&
  Mac.timingSafeEqual(utf8Encoder.encode(left), utf8Encoder.encode(right))

const sameStringSet = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean => {
  const leftSet = new Set(left)
  const rightSet = new Set(right)

  if (leftSet.size !== rightSet.size) return false
  for (const value of leftSet) {
    if (!rightSet.has(value)) return false
  }

  return true
}

const tokenHashProfile = (
  algorithm: Jwk.Algorithm
): { readonly algorithm: Digest.Algorithm; readonly octets: number } => {
  switch (algorithm) {
    case "RS256":
    case "PS256":
    case "ES256":
    case "HS256":
      return { algorithm: Digest.sha256, octets: 16 }
    case "RS384":
    case "PS384":
    case "ES384":
    case "HS384":
      return { algorithm: Digest.sha384, octets: 24 }
    case "RS512":
    case "PS512":
    case "ES512":
    case "HS512":
    case "EdDSA":
      return { algorithm: Digest.sha512, octets: 32 }
  }
}

const decodeNonEmptySecret = (
  value: string | Redacted.Redacted<string>,
  maxLength: number,
  name: string
): Effect.Effect<string, OAuthError.OAuthError> =>
  V.revealString(value, () => V.invalidArgument(`${name} is unavailable`)).pipe(
    Effect.filterOrFail(
      (text) => text.length > 0 && text.length <= maxLength,
      () => V.invalidArgument(`${name} must be a non-empty string`)
    )
  )

const parseStringList = Effect.fnUntraced(function*(
  name: string,
  values: ReadonlyArray<string> | undefined,
  maxItems: number,
  maxLength: number,
  requireNonEmpty: boolean
): Effect.fn.Return<ReadonlyArray<string>, OAuthError.OAuthError> {
  if (values === undefined) return []
  if (values.length > maxItems) {
    return yield* V.invalidArgument(`Invalid ${name}`)
  }
  if (requireNonEmpty && values.length === 0) {
    return yield* V.invalidArgument(`${name} must not be empty`)
  }

  const copy: Array<string> = []

  for (const item of values) {
    if (item.length === 0 || item.length > maxLength) {
      return yield* V.invalidArgument(`Invalid entry in ${name}`)
    }
    copy.push(item)
  }

  return copy
})

const parsePolicy = Effect.fnUntraced(function*(
  options: PolicyOptions
): Effect.fn.Return<ParsedPolicy, OAuthError.OAuthError> {
  const clientId = yield* V.configuration(V.text(1024), options.clientId, "Invalid OIDC clientId")

  const alternativeClientIds = yield* parseStringList(
    "alternativeClientIds",
    options.alternativeClientIds,
    64,
    1024,
    false
  )

  const additionalTrustedAudiences = yield* parseStringList(
    "additionalTrustedAudiences",
    options.additionalTrustedAudiences,
    64,
    1024,
    false
  )

  const clockToleranceMillis = yield* V.finiteMillis(
    "clockTolerance",
    options.clockTolerance ?? "30 seconds"
  )

  const allowedTypList = options.allowedTyp === undefined
    ? ["JWT"]
    : yield* parseStringList("allowedTyp", options.allowedTyp, 64, 256, true)

  const allowedTyp = new Set<string>()

  for (const entry of allowedTypList) {
    const normalized = normalizeMediaType(entry)

    if (normalized === undefined) {
      return yield* V.invalidArgument("Invalid entry in allowedTyp")
    }
    allowedTyp.add(normalized)
  }

  const maxTokenLength = yield* V.positiveInteger(
    "maxTokenLength",
    options.maxTokenLength ?? 65536
  )

  const rpClientIds = new Set<string>([clientId, ...alternativeClientIds])
  const trustedAudiences = new Set<string>([...rpClientIds, ...additionalTrustedAudiences])

  return {
    rpClientIds,
    trustedAudiences,
    requireAzpForMultipleAudiences: options.requireAzpForMultipleAudiences ?? true,
    clockToleranceMillis,
    allowedTyp,
    requireTyp: options.requireTyp ?? false,
    maxTokenLength,
    issuerPolicy: options.issuerPolicy
  }
})

const parseAlgorithms = Effect.fnUntraced(function*(
  algorithms: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
): Effect.fn.Return<ReadonlyArray<Jwk.AsymmetricAlgorithm>, OAuthError.OAuthError> {
  if (algorithms === undefined) return defaultAsymmetricAlgorithms
  if (algorithms.length === 0 || algorithms.length > 16) {
    return yield* V.invalidArgument("algorithms must be a non-empty list of asymmetric algorithms")
  }

  const copy: Array<Jwk.AsymmetricAlgorithm> = []

  for (const algorithm of algorithms) {
    if (!isAsymmetricAlgorithm(algorithm)) {
      return yield* V.invalidArgument("Unsupported asymmetric JWS algorithm")
    }
    if (!copy.includes(algorithm)) copy.push(algorithm)
  }

  return copy
})

const parseVerifyOptions = Effect.fnUntraced(function*(
  options: VerifyOptions<any> | undefined
): Effect.fn.Return<ParsedVerifyInput, OAuthError.OAuthError> {
  if (options === undefined) {
    return {
      claimsSchema: undefined,
      nonce: undefined,
      maxAgeSeconds: undefined,
      requestedAtMillis: undefined,
      accessToken: undefined,
      code: undefined,
      requireCodeHash: false,
      previous: undefined
    }
  }

  const nonce = options.nonce === undefined
    ? undefined
    : yield* decodeNonEmptySecret(options.nonce, 4096, "nonce").pipe(
      Effect.filterOrFail(
        V.isWellFormedUnicode,
        () => V.invalidArgument("nonce must be a well-formed Unicode string")
      )
    )

  const maxAgeSeconds = options.maxAge === undefined
    ? undefined
    : yield* V.wholeSeconds("maxAge", options.maxAge)

  let requestedAtMillis: number | undefined

  if (options.requestedAt !== undefined) {
    const millis = DateTime.toEpochMillis(options.requestedAt)

    if (!Number.isFinite(millis) || millis < 0) {
      return yield* V.invalidArgument("requestedAt must be a non-negative instant")
    }
    requestedAtMillis = millis
  }

  const accessToken = options.accessToken === undefined
    ? undefined
    : yield* decodeNonEmptySecret(options.accessToken, 16384, "accessToken")

  const code = options.code === undefined
    ? undefined
    : yield* decodeNonEmptySecret(options.code, 16384, "code")

  let previous: ParsedVerifyInput["previous"]

  if (options.previous !== undefined) {
    const subject = yield* V.configuration(
      V.text(1024),
      options.previous.subject,
      "Invalid previous.subject"
    )

    const issuer = yield* V.configuration(
      V.text(2048),
      options.previous.issuer,
      "Invalid previous.issuer"
    )

    const audience = typeof options.previous.audience === "string"
      ? [
        yield* V.configuration(
          V.text(1024),
          options.previous.audience,
          "Invalid previous.audience"
        )
      ]
      : yield* parseStringList("previous.audience", options.previous.audience, 64, 1024, true)

    const previousNonce = options.previous.nonce === undefined
      ? undefined
      : yield* decodeNonEmptySecret(options.previous.nonce, 4096, "previous.nonce").pipe(
        Effect.filterOrFail(
          V.isWellFormedUnicode,
          () => V.invalidArgument("previous.nonce must be a well-formed Unicode string")
        )
      )

    let authenticatedAtMillis: number | undefined

    if (options.previous.authenticatedAt !== undefined) {
      const millis = DateTime.toEpochMillis(options.previous.authenticatedAt)

      if (!Number.isFinite(millis) || millis < 0) {
        return yield* V.invalidArgument("Invalid previous.authenticatedAt")
      }
      authenticatedAtMillis = millis
    }

    previous = {
      subject,
      issuer,
      audience,
      nonce: previousNonce,
      authenticatedAtMillis
    }
  }

  return {
    claimsSchema: options.claims,
    nonce,
    maxAgeSeconds,
    requestedAtMillis,
    accessToken,
    code,
    requireCodeHash: options.requireCodeHash ?? false,
    previous
  }
})

const discoveryFailed = (description: string): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.DiscoveryFailed({ description })
  })

const mapJwsError = (
  error: JoseError.JoseError,
  kid?: string | undefined
): OAuthError.OAuthError => {
  switch (error.reason._tag) {
    case "InvalidToken":
    case "InvalidArgument":
    case "DecryptionFailed":
      return tokenFailed("malformed", error)
    case "AlgorithmNotAllowed":
      return tokenFailed("algorithm", error)
    case "KeySetUnavailable":
      return jwksTransportFailed(error.message, error)
    case "KeyNotFound":
      return tokenFailed("keyNotFound", error)
    case "AmbiguousKey":
      return tokenFailed(kid === undefined ? "keyNotFound" : "key", error)
    case "InvalidKey":
    case "CryptoFailed":
    case "ClaimValidationFailed":
      return tokenFailed("key", error)
    case "SignatureVerificationFailed":
      return tokenFailed("signature")
  }
}

// Normalize unexpected JOSE error reasons from a custom `Jwks.Jwks` resolver
// at the key-resolution boundary so pre-signature faults can never masquerade
// as post-signature claim failures.
const guardKeySet = (jwks: Jwks.Jwks["Service"]): Jwks.Jwks["Service"] =>
  Jwks.Jwks.of({
    resolve: (selection) =>
      jwks.resolve(selection).pipe(
        Effect.catchCause((cause) =>
          Effect.failCause(
            Cause.map(cause, (error) => {
              switch (error.reason._tag) {
                case "KeyNotFound":
                case "AmbiguousKey":
                case "InvalidKey":
                case "CryptoFailed":
                case "KeySetUnavailable":
                  return error
                case "InvalidToken":
                case "InvalidArgument":
                case "AlgorithmNotAllowed":
                case "SignatureVerificationFailed":
                case "DecryptionFailed":
                case "ClaimValidationFailed":
                  return new JoseError.JoseError({
                    reason: new JoseError.InvalidKey({
                      description: error.message,
                      cause: error
                    })
                  })
              }
            })
          )
        )
      )
  })

const isAuthTimeTooOld = (
  authTime: number,
  referenceMillis: number,
  maxAgeSeconds: number,
  clockToleranceMillis: number
): boolean => {
  const cutoffMillis = referenceMillis - maxAgeSeconds * 1000 - clockToleranceMillis

  return Number.isInteger(authTime)
    ? authTime < Math.floor(cutoffMillis / 1000)
    : authTime < cutoffMillis / 1000
}

const authTimeMillis = (authTime: number): number => {
  const rounded = Math.round(authTime * 1000)

  return rounded / 1000 === authTime ? rounded : Math.trunc(authTime * 1000)
}

const verifyTokenPayload = Effect.fnUntraced(function*(
  verified: Jws.Verified,
  signingKey: Jwk.PublicKey | undefined,
  configuredIssuer: string,
  policy: ParsedPolicy,
  input: ParsedVerifyInput
): Effect.fn.Return<VerifiedIdToken<any>, OAuthError.OAuthError, Digest.Digest> {
  const protectedHeader = verified.protectedHeader

  // 1. typ check immediately after signature verification, before JSON/exp/claim checks.
  const typ = protectedHeader.typ

  if (typ === undefined) {
    if (policy.requireTyp) return yield* tokenFailed("typ")
  } else {
    const normalizedTyp = normalizeMediaType(typ)

    if (normalizedTyp === undefined || !policy.allowedTyp.has(normalizedTyp)) {
      return yield* tokenFailed("typ")
    }
  }

  // 2. JSON & registered claim schema decoding.
  const payloadText = yield* Effect.try({
    try: () => utf8Decoder.decode(verified.payload),
    catch: () => tokenFailed("claim")
  })

  const rawClaims = yield* Effect.try({
    try: () => JSON.parse(payloadText) as unknown,
    catch: () => tokenFailed("claim")
  }).pipe(
    Effect.filterOrFail(
      (value): value is Record<string, Schema.Json> => V.isBoundedJsonObject(value, true),
      () => tokenFailed("claim")
    )
  )

  const claims = yield* V.decode(IdClaims, rawClaims, () => tokenFailed("claim"))

  // 3. Issuer policy.
  if (policy.issuerPolicy !== undefined) {
    yield* policy.issuerPolicy({
      configuredIssuer,
      tokenIssuer: claims.iss,
      claims: rawClaims,
      ...(signingKey === undefined ? {} : { signingKey })
    })
  } else if (claims.iss !== configuredIssuer) {
    return yield* tokenFailed("issuer")
  }

  // 4. Audience and azp checks (OIDC Core §3.1.3.7 Rules 3-5).
  const audiences: ReadonlyArray<string> = typeof claims.aud === "string" ? [claims.aud] : claims.aud

  if (
    !audiences.some((audience) => policy.rpClientIds.has(audience)) ||
    !audiences.every((audience) => policy.trustedAudiences.has(audience))
  ) {
    return yield* tokenFailed("audience")
  }

  if (claims.azp !== undefined && !policy.rpClientIds.has(claims.azp)) {
    return yield* tokenFailed("audience")
  }

  if (policy.requireAzpForMultipleAudiences && audiences.length > 1 && claims.azp === undefined) {
    return yield* tokenFailed("audience")
  }

  // 5. Time claims: exp, nbf, iat, and future auth_time.
  const nowMillis = yield* Clock.currentTimeMillis
  const minExp = (nowMillis - policy.clockToleranceMillis) / 1000
  const maxIssuedAt = (nowMillis + policy.clockToleranceMillis) / 1000

  if (claims.exp <= minExp) {
    return yield* tokenFailed("expired")
  }

  if (
    (claims.nbf !== undefined && claims.nbf > maxIssuedAt) ||
    claims.iat > maxIssuedAt ||
    (claims.auth_time !== undefined && claims.auth_time > maxIssuedAt)
  ) {
    return yield* tokenFailed("notYetValid")
  }

  // 6. Nonce and refresh continuity (OIDC Core §3.1.3.7 Rule 11 & §12.2).
  if (input.previous === undefined) {
    if (input.nonce !== undefined) {
      if (claims.nonce === undefined || !constantTimeEqual(claims.nonce, input.nonce)) {
        return yield* tokenFailed("nonce")
      }
    } else if (claims.nonce !== undefined) {
      return yield* tokenFailed("nonce")
    }

    // 7. max_age freshness (initial flow only).
    if (input.maxAgeSeconds !== undefined) {
      if (
        input.requestedAtMillis !== undefined &&
        input.requestedAtMillis > nowMillis + policy.clockToleranceMillis
      ) {
        return yield* tokenFailed("maxAge")
      }
      if (claims.auth_time === undefined) {
        return yield* tokenFailed("maxAge")
      }

      if (
        isAuthTimeTooOld(
          claims.auth_time,
          input.requestedAtMillis ?? nowMillis,
          input.maxAgeSeconds,
          policy.clockToleranceMillis
        )
      ) {
        return yield* tokenFailed("maxAge")
      }
    }
  } else {
    if (
      claims.iss !== input.previous.issuer ||
      claims.sub !== input.previous.subject ||
      !sameStringSet(audiences, input.previous.audience)
    ) {
      return yield* tokenFailed("continuity")
    }

    if (claims.nonce !== undefined) {
      const expectedNonce = input.previous.nonce ?? input.nonce

      if (expectedNonce === undefined || !constantTimeEqual(claims.nonce, expectedNonce)) {
        return yield* tokenFailed("nonce")
      }
    }

    if (
      input.previous.authenticatedAtMillis !== undefined &&
      claims.auth_time !== undefined &&
      authTimeMillis(claims.auth_time) !== input.previous.authenticatedAtMillis
    ) {
      return yield* tokenFailed("continuity")
    }
  }

  // 8. at_hash and c_hash (OIDC Core §3.1.3.6, §3.1.3.8, §3.3.2.11).
  const hashProfile = tokenHashProfile(protectedHeader.alg)

  const checkHash = Effect.fnUntraced(function*(claimValue: string, secret: string) {
    const expectedBytes = decodeHashBytes(claimValue, hashProfile.octets)

    if (expectedBytes === undefined) {
      return yield* tokenFailed("hash")
    }
    const digests = yield* Digest.Digest

    const digest = yield* digests
      .digest(hashProfile.algorithm, utf8Encoder.encode(secret))
      .pipe(Effect.mapError((cause) => tokenFailed("hash", cause)))

    if (!Mac.timingSafeEqual(expectedBytes, digest.subarray(0, hashProfile.octets))) {
      return yield* tokenFailed("hash")
    }
  })

  if (input.accessToken !== undefined && claims.at_hash !== undefined) {
    yield* checkHash(claims.at_hash, input.accessToken)
  }

  if (input.requireCodeHash) {
    if (input.code === undefined || claims.c_hash === undefined) {
      return yield* tokenFailed("hash")
    }
    yield* checkHash(claims.c_hash, input.code)
  } else if (input.code !== undefined && claims.c_hash !== undefined) {
    yield* checkHash(claims.c_hash, input.code)
  }

  // Re-read time after optional digest I/O so expired tokens cannot escape.
  const finishedMillis = yield* Clock.currentTimeMillis

  if (claims.exp <= (finishedMillis - policy.clockToleranceMillis) / 1000) {
    return yield* tokenFailed("expired")
  }
  if (
    input.previous === undefined &&
    input.maxAgeSeconds !== undefined &&
    input.requestedAtMillis === undefined &&
    claims.auth_time !== undefined &&
    isAuthTimeTooOld(
      claims.auth_time,
      finishedMillis,
      input.maxAgeSeconds,
      policy.clockToleranceMillis
    )
  ) {
    return yield* tokenFailed("maxAge")
  }

  const decodedClaims: unknown = input.claimsSchema === undefined
    ? rawClaims
    : yield* (Schema.decodeUnknownEffect(input.claimsSchema)(rawClaims, { reportInput: false }) as Effect.Effect<
      unknown,
      Schema.SchemaError
    >).pipe(
      Effect.mapError((cause) => tokenFailed("claim", cause))
    )

  return {
    subject: claims.sub,
    issuer: claims.iss,
    audience: [...audiences],
    claims: Redacted.make(decodedClaims),
    protectedHeader,
    ...(claims.auth_time === undefined
      ? {}
      : {
        authenticatedAt: DateTime.makeUnsafe(authTimeMillis(claims.auth_time))
      })
  }
})

const decodeTokenString = (
  idToken: string | Redacted.Redacted<string>,
  maxTokenLength: number
): Effect.Effect<string, OAuthError.OAuthError> =>
  V.revealString(idToken, () => tokenFailed("malformed")).pipe(
    Effect.filterOrFail(
      (token) => token.length > 0 && token.length <= maxTokenLength,
      () => tokenFailed("malformed")
    )
  )

// Enforces token format and header checks before discovery or key-source I/O
// so malformed tokens fail locally and never mask `malformed` with discovery or
// missing-`jwks_uri` errors.
const checkCompactFormat = Effect.fnUntraced(function*(
  rawToken: string
): Effect.fn.Return<Jws.ProtectedHeader, OAuthError.OAuthError> {
  const parts = rawToken.split(".")

  if (parts.length !== 3) return yield* tokenFailed("malformed")
  const [headerSegment, payloadSegment, signatureSegment] = parts

  if (
    !isCanonicalBase64Url(headerSegment) ||
    !isCanonicalBase64Url(payloadSegment) ||
    !isCanonicalBase64Url(signatureSegment)
  ) {
    return yield* tokenFailed("malformed")
  }

  const decodedHeader = Base64Url.decode(headerSegment)

  if (Result.isFailure(decodedHeader)) return yield* tokenFailed("malformed")

  const headerJson = yield* Effect.try({
    try: () => JSON.parse(utf8Decoder.decode(decodedHeader.success)) as unknown,
    catch: () => tokenFailed("malformed")
  }).pipe(
    Effect.filterOrFail(
      (value): value is Record<string, Schema.Json> =>
        V.isBoundedJsonObject(value, true) &&
        !Object.hasOwn(value, "crit") &&
        !Object.hasOwn(value, "b64"),
      () => tokenFailed("malformed")
    )
  )

  return yield* V.decode(Jws.ProtectedHeader, headerJson, () => tokenFailed("malformed"))
})

/**
 * Verifies a compact ID token with a known verification key (`Jwk.PublicKey`
 * or `Jwk.SecretKey<Jwk.HmacAlgorithm>`). Requires no `Discovery` or
 * `HttpClient` service.
 *
 * **Example** (Verifying an ID token with a known key and typed claims)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Redacted, Schema } from "effect"
 * import { Digest, Mac, SecureRandom, Signature } from "effect/crypto"
 * import { Jwk, Jwt } from "effect/jose"
 * import { Oidc } from "effect/oauth"
 *
 * const layer = Layer.mergeAll(
 *   Digest.layerWebCrypto,
 *   Mac.layerWebCrypto,
 *   Signature.layerWebCrypto
 * ).pipe(Layer.provide(SecureRandom.layerWebCrypto))
 *
 * const email = await Effect.runPromise(Effect.gen(function*() {
 *   const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "k1" })
 *   const signingKey = yield* Jwk.importPrivate(pair.privateKey, "ES256")
 *   const verifyKey = yield* Jwk.importPublic(pair.publicKey, "ES256")
 *   const now = Math.floor(Date.now() / 1000)
 *   const token = yield* Jwt.sign(
 *     Schema.Struct({ iss: Schema.String, sub: Schema.String, aud: Schema.String, iat: Schema.Finite, exp: Schema.Finite, email: Schema.String }),
 *     { iss: "https://issuer.example", sub: "u1", aud: "client-1", iat: now, exp: now + 300, email: "ada@example.com" },
 *     signingKey,
 *     { typ: "JWT" }
 *   )
 *   const verified = yield* Oidc.verify(token, verifyKey, {
 *     issuer: "https://issuer.example",
 *     clientId: "client-1",
 *     claims: Oidc.StandardClaims
 *   })
 *   return Redacted.value(verified.claims).email
 * }).pipe(Effect.provide(layer)))
 * email // => "ada@example.com"
 * ```
 *
 * @see {@link verifyWithKeySet} for verifying against a `Jwks.Jwks` service
 *
 * @stability unstable
 * @category verification
 * @since 4.2.0
 */
export const verify: {
  <K extends Jwk.VerificationKey, S extends Schema.Constraint>(
    idToken: string | Redacted.Redacted<string>,
    key: K,
    options: PolicyOptions & VerifyOptions<S> & { readonly issuer: string; readonly claims: S }
  ): Effect.Effect<
    VerifiedIdToken<S["Type"]>,
    OAuthError.OAuthError,
    Jws.KeyRequirements<K> | Digest.Digest | S["DecodingServices"]
  >
  <K extends Jwk.VerificationKey>(
    idToken: string | Redacted.Redacted<string>,
    key: K,
    options: PolicyOptions & VerifyOptions & { readonly issuer: string }
  ): Effect.Effect<VerifiedIdToken, OAuthError.OAuthError, Jws.KeyRequirements<K> | Digest.Digest>
} = Effect.fnUntraced(function*<K extends Jwk.VerificationKey>(
  idToken: string | Redacted.Redacted<string>,
  key: K,
  options: PolicyOptions & VerifyOptions<any> & { readonly issuer: string }
): Effect.fn.Return<
  VerifiedIdToken<any>,
  OAuthError.OAuthError,
  Jws.KeyRequirements<K> | Digest.Digest
> {
  const policy = yield* parsePolicy(options)
  const configuredIssuer = yield* V.configuration(V.Issuer, options.issuer, "Invalid OIDC issuer")
  const input = yield* parseVerifyOptions(options)
  const rawToken = yield* decodeTokenString(idToken, policy.maxTokenLength)

  const verified = yield* Jws.verify(rawToken, key).pipe(
    Effect.catchCause((cause) => Effect.failCause(Cause.map(cause, mapJwsError)))
  )

  const verificationKey: Jwk.VerificationKey = key
  const signingKey = verificationKey._tag === "PublicKey" ? verificationKey : undefined

  return yield* verifyTokenPayload(verified, signingKey, configuredIssuer, policy, input)
}) as any

const verifyWithKeySetInternal = Effect.fnUntraced(function*(
  rawToken: string,
  header: Jws.ProtectedHeader,
  configuredIssuer: string,
  policy: ParsedPolicy,
  algorithms: ReadonlyArray<Jwk.AsymmetricAlgorithm>,
  input: ParsedVerifyInput
): Effect.fn.Return<
  VerifiedIdToken<any>,
  OAuthError.OAuthError,
  Jwks.Jwks | Signature.Signature | Digest.Digest
> {
  if (
    algorithms.length === 0 ||
    !isAsymmetricAlgorithm(header.alg) ||
    !algorithms.includes(header.alg)
  ) {
    return yield* tokenFailed("algorithm")
  }

  const keySet = guardKeySet(yield* Jwks.Jwks)

  const verified = yield* Jws.verifyWithKeySet(rawToken, { algorithms }).pipe(
    Effect.provideService(Jwks.Jwks, keySet),
    Effect.catchCause((cause) => Effect.failCause(Cause.map(cause, (error) => mapJwsError(error, header.kid))))
  )

  return yield* verifyTokenPayload(verified, verified.key, configuredIssuer, policy, input)
})

/**
 * Verifies a compact ID token with an asymmetric public key resolved from
 * `Jwks.Jwks`. Requires no `Discovery` or `HttpClient` service.
 *
 * @see {@link verify} for verifying with a known key
 * @see {@link makeVerifier} for a `Discovery`-bound verifier service
 *
 * @stability unstable
 * @category verification
 * @since 4.2.0
 */
export const verifyWithKeySet: {
  <S extends Schema.Constraint>(
    idToken: string | Redacted.Redacted<string>,
    options:
      & PolicyOptions
      & VerifyOptions<S>
      & {
        readonly issuer: string
        readonly algorithms?: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
        readonly claims: S
      }
  ): Effect.Effect<
    VerifiedIdToken<S["Type"]>,
    OAuthError.OAuthError,
    Jwks.Jwks | Signature.Signature | Digest.Digest | S["DecodingServices"]
  >
  (
    idToken: string | Redacted.Redacted<string>,
    options:
      & PolicyOptions
      & VerifyOptions
      & {
        readonly issuer: string
        readonly algorithms?: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
      }
  ): Effect.Effect<
    VerifiedIdToken,
    OAuthError.OAuthError,
    Jwks.Jwks | Signature.Signature | Digest.Digest
  >
} = Effect.fnUntraced(function*(
  idToken: string | Redacted.Redacted<string>,
  options:
    & PolicyOptions
    & VerifyOptions<any>
    & {
      readonly issuer: string
      readonly algorithms?: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
    }
): Effect.fn.Return<
  VerifiedIdToken<any>,
  OAuthError.OAuthError,
  Jwks.Jwks | Signature.Signature | Digest.Digest
> {
  const policy = yield* parsePolicy(options)
  const configuredIssuer = yield* V.configuration(V.Issuer, options.issuer, "Invalid OIDC issuer")
  const algorithms = yield* parseAlgorithms(options.algorithms)
  const input = yield* parseVerifyOptions(options)
  const rawToken = yield* decodeTokenString(idToken, policy.maxTokenLength)
  const header = yield* checkCompactFormat(rawToken)

  return yield* verifyWithKeySetInternal(
    rawToken,
    header,
    configuredIssuer,
    policy,
    algorithms,
    input
  )
}) as any

const effectiveAlgorithmsFor = (
  configured: ReadonlyArray<Jwk.AsymmetricAlgorithm>,
  metadata: Discovery.Metadata
): ReadonlyArray<Jwk.AsymmetricAlgorithm> => {
  const advertised = metadata.id_token_signing_alg_values_supported

  return advertised === undefined
    ? configured
    : configured.filter((algorithm) => advertised.includes(algorithm))
}

const makeVerifyTransaction = (
  policy: ParsedPolicy,
  verifyCore: (
    idToken: string | Redacted.Redacted<string>,
    verifyOptions?: VerifyOptions<any>,
    expectedTransactionIssuer?: string | undefined
  ) => Effect.Effect<VerifiedIdToken<any>, OAuthError.OAuthError>
): Verifier["Service"]["verifyTransaction"] =>
  Effect.fnUntraced(function*(
    tokens: {
      readonly idToken?: string | Redacted.Redacted<string> | undefined
      readonly accessToken?: string | Redacted.Redacted<string> | undefined
    },
    transaction: {
      readonly issuer?: string | undefined
      readonly clientId: string
      readonly requestedAt: DateTime.Utc
      readonly nonce?: string | Redacted.Redacted<string> | undefined
      readonly maxAge?: Duration.Input | undefined
    },
    options?: {
      readonly claims?: Schema.Constraint | undefined
      readonly code?: string | Redacted.Redacted<string> | undefined
      readonly requireCodeHash?: boolean | undefined
    }
  ): Effect.fn.Return<VerifiedIdToken<any>, OAuthError.OAuthError> {
    if (!policy.rpClientIds.has(transaction.clientId)) {
      return yield* V.invalidArgument("Transaction clientId does not match OIDC verifier")
    }
    if (tokens.idToken === undefined) {
      return yield* new OAuthError.OAuthError({
        reason: new OAuthError.InvalidResponse({
          endpoint: "token",
          status: 200,
          description: "OIDC token response did not include an id_token"
        })
      })
    }

    return yield* verifyCore(
      tokens.idToken,
      {
        nonce: transaction.nonce,
        maxAge: transaction.maxAge,
        requestedAt: transaction.requestedAt,
        accessToken: tokens.accessToken,
        code: options?.code,
        requireCodeHash: options?.requireCodeHash,
        ...(options?.claims === undefined ? {} : { claims: options.claims })
      },
      transaction.issuer
    )
  }) as Verifier["Service"]["verifyTransaction"]

/**
 * Builds a {@link Verifier} service backed by `Discovery` and a
 * caller-supplied `Jwks.Jwks` service.
 *
 * **Details**
 *
 * Options are validated eagerly with zero network I/O during construction.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const makeVerifier = Effect.fnUntraced(function*(
  options: VerifierOptions
): Effect.fn.Return<
  Verifier["Service"],
  OAuthError.OAuthError,
  Discovery.Discovery | Jwks.Jwks | Signature.Signature | Digest.Digest
> {
  const policy = yield* parsePolicy(options)
  const algorithms = yield* parseAlgorithms(options.algorithms)
  const discovery = yield* Discovery.Discovery
  const jwks = yield* Jwks.Jwks
  const signature = yield* Signature.Signature
  const digest = yield* Digest.Digest

  const verifyCore = Effect.fnUntraced(function*(
    idToken: string | Redacted.Redacted<string>,
    verifyOptions?: VerifyOptions<any>,
    expectedTransactionIssuer?: string | undefined
  ): Effect.fn.Return<VerifiedIdToken<any>, OAuthError.OAuthError> {
    // Capture caller policy, token bounds, and compact format before discovery or JWKS I/O.
    const input = yield* parseVerifyOptions(verifyOptions)
    const rawToken = yield* decodeTokenString(idToken, policy.maxTokenLength)
    const header = yield* checkCompactFormat(rawToken)
    const metadata = yield* discovery.resolve

    if (expectedTransactionIssuer !== undefined && expectedTransactionIssuer !== metadata.issuer) {
      return yield* V.invalidArgument("Transaction issuer does not match authorization server")
    }

    const effective = effectiveAlgorithmsFor(algorithms, metadata)

    if (effective.length === 0) {
      return yield* discoveryFailed(
        "No configured ID-token signing algorithms are supported by discovery metadata"
      )
    }

    return yield* verifyWithKeySetInternal(
      rawToken,
      header,
      metadata.issuer,
      policy,
      effective,
      input
    ).pipe(
      Effect.provideService(Jwks.Jwks, jwks),
      Effect.provideService(Signature.Signature, signature),
      Effect.provideService(Digest.Digest, digest)
    )
  })

  const verifyIdToken = ((
    idToken: string | Redacted.Redacted<string>,
    verifyOptions?: VerifyOptions<any>
  ) => verifyCore(idToken, verifyOptions)) as Verifier["Service"]["verify"]

  return Verifier.of({
    verify: verifyIdToken,
    verifyTransaction: makeVerifyTransaction(policy, verifyCore)
  })
})

/**
 * Layer that provides {@link Verifier} from `Discovery` and `Jwks.Jwks`.
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layerVerifier = (
  options: VerifierOptions
): Layer.Layer<
  Verifier,
  OAuthError.OAuthError,
  Discovery.Discovery | Jwks.Jwks | Signature.Signature | Digest.Digest
> => Layer.effect(Verifier, makeVerifier(options))

const validateRemoteJwksOptions = Effect.fnUntraced(function*(
  options: Omit<Jwks.RemoteOptions, "url"> | undefined
): Effect.fn.Return<Omit<Jwks.RemoteOptions, "url">, OAuthError.OAuthError> {
  if (options === undefined) return {}
  if (options.timeToLive !== undefined) {
    yield* V.positiveFiniteMillis("jwks.timeToLive", options.timeToLive)
  }
  if (options.cooldown !== undefined) {
    yield* V.finiteMillis("jwks.cooldown", options.cooldown)
  }
  if (options.timeout !== undefined) {
    yield* V.positiveFiniteMillis("jwks.timeout", options.timeout)
  }
  if (options.maxResponseBytes !== undefined) {
    yield* V.positiveInteger("jwks.maxResponseBytes", options.maxResponseBytes)
  }
  if (options.maxKeys !== undefined) {
    yield* V.positiveInteger("jwks.maxKeys", options.maxKeys)
  }
  if (options.filter !== undefined && !Predicate.isFunction(options.filter)) {
    return yield* V.invalidArgument("jwks.filter must be a function")
  }

  return {
    ...(options.timeToLive === undefined ? {} : { timeToLive: options.timeToLive }),
    ...(options.cooldown === undefined ? {} : { cooldown: options.cooldown }),
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    ...(options.maxResponseBytes === undefined
      ? {}
      : { maxResponseBytes: options.maxResponseBytes }),
    ...(options.maxKeys === undefined ? {} : { maxKeys: options.maxKeys }),
    ...(options.filter === undefined ? {} : { filter: options.filter })
  }
})

// Local-development HTTP loopback JWKS resolver mirroring `Jwks.makeRemote`
// caching/coalescing semantics when both `issuer` and `jwks_uri` are HTTP loopback.
const makeLoopbackRemoteJwks = Effect.fnUntraced(function*(
  url: string,
  options: Omit<Jwks.RemoteOptions, "url">
): Effect.fn.Return<
  Jwks.Jwks["Service"],
  OAuthError.OAuthError,
  HttpClient.HttpClient | Scope.Scope
> {
  const timeToLive = yield* V.positiveFiniteMillis("jwks.timeToLive", options.timeToLive ?? "10 minutes")
  const cooldown = yield* V.finiteMillis("jwks.cooldown", options.cooldown ?? "30 seconds")
  const timeoutMs = yield* V.positiveFiniteMillis("jwks.timeout", options.timeout ?? "5 seconds")
  const maxResponseBytes = yield* V.positiveInteger("jwks.maxResponseBytes", options.maxResponseBytes ?? 131072)
  const maxKeys = yield* V.positiveInteger("jwks.maxKeys", options.maxKeys ?? 64)
  const filter = options.filter

  const http = yield* HttpClient.HttpClient
  const scope = yield* Effect.scope

  interface LoopbackSnapshot {
    readonly local: Jwks.Jwks["Service"]
    readonly expiresAt: number
  }

  let cache: LoopbackSnapshot | undefined
  let pending: Deferred.Deferred<LoopbackSnapshot, JoseError.JoseError> | undefined
  let lastAttempt = -Infinity
  let lastFailed = false
  let closed = false

  const unavailable = (description: string, cause?: unknown) =>
    new JoseError.JoseError({ reason: new JoseError.KeySetUnavailable({ description, cause }) })

  const closedExit = Exit.fail(unavailable("The key set scope is closed"))

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true
      if (pending !== undefined) Deferred.doneUnsafe(pending, closedExit)
    })
  )

  const fetchKeySet: Effect.Effect<LoopbackSnapshot, JoseError.JoseError> = Effect.gen(function*() {
    const response = yield* Transport.request(
      http,
      HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson),
      { timeoutMs, maxResponseBytes },
      "jwks"
    ).pipe(Effect.mapError((cause) => unavailable(cause.message, cause)))

    if (response.status !== 200) {
      return yield* unavailable(`The key set endpoint responded with status ${response.status}`)
    }

    const doc = yield* Transport.json(response, "jwks").pipe(
      Effect.mapError((cause) => unavailable(cause.message, cause))
    )
    const raw = Redacted.value(doc.body)
    const rawKeys = raw.keys

    if (Array.isArray(rawKeys) && rawKeys.length > maxKeys) {
      return yield* unavailable(`The key set has more than ${maxKeys} keys`)
    }

    const filtered = filter === undefined || !Array.isArray(rawKeys) ? raw : {
      ...raw,
      keys: rawKeys.filter((jwk) => Predicate.isObject(jwk) && filter(jwk as Record<string, unknown>))
    }

    const keySet = yield* Schema.decodeUnknownEffect(Jwks.KeySet)(filtered).pipe(
      Effect.mapError((cause) => unavailable("The key set document is invalid", cause))
    )

    const local = yield* Jwks.makeLocal(keySet)

    return {
      local,
      expiresAt: (yield* Clock.currentTimeMillis) + timeToLive
    }
  })

  const refresh = (now: number, stale?: LoopbackSnapshot) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend((): Effect.Effect<LoopbackSnapshot | undefined, JoseError.JoseError> => {
        if (closed) return closedExit
        if (cache !== undefined && cache !== stale && cache.expiresAt > now) return Effect.succeed(cache)
        if (pending !== undefined) return restore(Deferred.await(pending))
        if ((stale !== undefined || lastFailed) && now - lastAttempt < cooldown) return Effect.succeed(undefined)
        lastAttempt = now
        const result = (pending = Deferred.makeUnsafe<LoopbackSnapshot, JoseError.JoseError>())

        return fetchKeySet.pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              pending = undefined
              lastFailed = Exit.isFailure(exit)
              if (Exit.isSuccess(exit)) cache = exit.value
              Deferred.doneUnsafe(
                result,
                Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? closedExit : exit
              )
            })
          ),
          Effect.forkIn(scope, { uninterruptible: false }),
          Effect.andThen(restore(Deferred.await(result)))
        )
      })
    )

  const resolve = (selection: Jwks.Selection) =>
    Effect.flatMap(Clock.currentTimeMillis, (now): Effect.Effect<Jwk.PublicKey, JoseError.JoseError> => {
      if (closed) return closedExit
      const current = cache

      if (current !== undefined && current.expiresAt > now) {
        return current.local.resolve(selection).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "KeyNotFound",
            () =>
              Effect.flatMap(refresh(now, current), (snapshot) =>
                snapshot === undefined
                  ? Effect.fail(new JoseError.JoseError({ reason: new JoseError.KeyNotFound() }))
                  : snapshot.local.resolve(selection))
          )
        )
      }

      return Effect.flatMap(refresh(now), (snapshot) =>
        snapshot === undefined
          ? Effect.fail(unavailable("The key set is cooling down after a failed fetch"))
          : snapshot.local.resolve(selection))
    })

  return Jwks.Jwks.of({ resolve })
})

interface CachedJwks {
  readonly uri: string
  readonly service: Jwks.Jwks["Service"]
  readonly scope: Scope.Closeable
  active: number
  retired: boolean
}

/**
 * Builds a scoped {@link Verifier} service that lazily initializes a remote
 * `Jwks.Jwks` resolver from the discovered `jwks_uri`.
 *
 * **Details**
 *
 * Options are validated eagerly with zero network I/O during construction. On
 * the first verification, `metadata.jwks_uri` must be an HTTPS URL (or an HTTP
 * loopback URL when `metadata.issuer` is also an HTTP loopback URL); concurrent
 * initializations coalesce via a `Deferred`, and if discovery rotates
 * `jwks_uri`, the replacement key set is built in a fresh sequential child
 * scope while the previous child scope is torn down.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const makeVerifierRemote = Effect.fnUntraced(function*(
  options: VerifierOptions & { readonly jwks?: Omit<Jwks.RemoteOptions, "url"> | undefined }
): Effect.fn.Return<
  Verifier["Service"],
  OAuthError.OAuthError,
  Discovery.Discovery | HttpClient.HttpClient | Signature.Signature | Digest.Digest | Scope.Scope
> {
  const policy = yield* parsePolicy(options)
  const algorithms = yield* parseAlgorithms(options.algorithms)
  const jwksOptions = yield* validateRemoteJwksOptions(options.jwks)
  const discovery = yield* Discovery.Discovery
  const hardenedHttp = yield* Transport.capture
  const signature = yield* Signature.Signature
  const digest = yield* Digest.Digest
  const layerScope = yield* Effect.scope

  let current: CachedJwks | undefined

  let pending:
    | {
      readonly uri: string
      readonly deferred: Deferred.Deferred<CachedJwks, OAuthError.OAuthError>
    }
    | undefined

  let closed = false

  const closedExit = Exit.fail(jwksTransportFailed("The verifier scope is closed"))

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true
      if (pending !== undefined) Deferred.doneUnsafe(pending.deferred, closedExit)
    })
  )

  const releaseJwks = (cached: CachedJwks): Effect.Effect<void> =>
    Effect.suspend(() => {
      cached.active--

      return cached.retired && cached.active === 0
        ? Scope.close(cached.scope, Exit.void).pipe(Effect.ignore)
        : Effect.void
    })

  const withJwks = <A, E, R>(
    issuer: string,
    jwksUri: string | undefined,
    body: (service: Jwks.Jwks["Service"]) => Effect.Effect<A, E, R>
  ): Effect.Effect<A, E | OAuthError.OAuthError, R> =>
    Effect.suspend(() => {
      if (
        jwksUri === undefined ||
        !V.isValidEndpoint(jwksUri) ||
        !V.endpointMatchesIssuer(issuer, jwksUri)
      ) {
        return Effect.fail(
          discoveryFailed(
            "Asymmetric OIDC verification requires a valid HTTPS jwks_uri (or HTTP loopback matching an HTTP loopback issuer)"
          )
        )
      }

      const normalizedUri = new URL(jwksUri).href
      const isHttps = V.isHttpsUrl(normalizedUri)

      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function*() {
          while (true) {
            if (closed) return yield* closedExit

            if (current !== undefined && current.uri === normalizedUri) {
              const cached = current

              cached.active++

              return yield* restore(body(cached.service)).pipe(
                Effect.ensuring(releaseJwks(cached))
              )
            }

            if (pending !== undefined) {
              const activePending = pending

              if (activePending.uri === normalizedUri) {
                const cached = yield* restore(Deferred.await(activePending.deferred))

                if (closed) return yield* closedExit
                if (cached.retired) continue
                cached.active++

                return yield* restore(body(cached.service)).pipe(
                  Effect.ensuring(releaseJwks(cached))
                )
              }

              yield* restore(Deferred.await(activePending.deferred)).pipe(
                Effect.catch(() => Effect.void)
              )
              continue
            }

            const deferred = Deferred.makeUnsafe<CachedJwks, OAuthError.OAuthError>()

            pending = { uri: normalizedUri, deferred }

            const settle = (exit: Exit.Exit<CachedJwks, OAuthError.OAuthError>) => {
              if (pending?.deferred === deferred) pending = undefined
              Deferred.doneUnsafe(
                deferred,
                Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? closedExit : exit
              )
            }

            const initialize = Effect.gen(function*() {
              const childScope = yield* Scope.fork(layerScope, "sequential")

              const buildJwks = isHttps
                ? Jwks.makeRemote({
                  ...jwksOptions,
                  url: normalizedUri
                }).pipe(
                  Effect.catchCause((cause) =>
                    Effect.failCause(
                      Cause.map(cause, (error) =>
                        error.reason._tag === "InvalidArgument"
                          ? V.invalidArgument(error.message, error)
                          : jwksTransportFailed(
                            "Could not initialize remote JWKS resolver",
                            error
                          ))
                    )
                  )
                )
                : makeLoopbackRemoteJwks(normalizedUri, jwksOptions)

              const service = yield* buildJwks.pipe(
                Effect.provideService(HttpClient.HttpClient, hardenedHttp),
                Effect.provideService(Scope.Scope, childScope),
                Effect.onError(() => Scope.close(childScope, Exit.void).pipe(Effect.ignore))
              )

              if (closed) {
                yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore)

                return yield* closedExit
              }

              const next: CachedJwks = {
                uri: normalizedUri,
                service,
                scope: childScope,
                active: 0,
                retired: false
              }

              const previous = current

              current = next
              pending = undefined
              if (previous !== undefined) {
                previous.retired = true
                if (previous.active === 0) {
                  yield* Scope.close(previous.scope, Exit.void).pipe(Effect.ignore)
                }
              }

              return next
            }).pipe(Effect.onExit((exit) => Effect.sync(() => settle(exit))))

            const initFiber = yield* Effect.forkIn(initialize, layerScope, {
              uninterruptible: false
            })

            // Settle `deferred` even if `layerScope` closes before `initFiber`
            // runs its first step (when `Effect.onExit` never fires).
            initFiber.addObserver(settle)

            const cached = yield* restore(Deferred.await(deferred))

            if (closed) return yield* closedExit
            if (cached.retired) continue
            cached.active++

            return yield* restore(body(cached.service)).pipe(Effect.ensuring(releaseJwks(cached)))
          }
        })
      )
    })

  const verifyCore = Effect.fnUntraced(function*(
    idToken: string | Redacted.Redacted<string>,
    verifyOptions?: VerifyOptions<any>,
    expectedTransactionIssuer?: string | undefined
  ): Effect.fn.Return<VerifiedIdToken<any>, OAuthError.OAuthError> {
    // Capture caller policy, token bounds, and compact format before discovery or JWKS I/O.
    const input = yield* parseVerifyOptions(verifyOptions)

    if (closed) return yield* closedExit
    const rawToken = yield* decodeTokenString(idToken, policy.maxTokenLength)
    const header = yield* checkCompactFormat(rawToken)
    const metadata = yield* discovery.resolve

    if (expectedTransactionIssuer !== undefined && expectedTransactionIssuer !== metadata.issuer) {
      return yield* V.invalidArgument("Transaction issuer does not match authorization server")
    }

    const effective = effectiveAlgorithmsFor(algorithms, metadata)

    if (effective.length === 0) {
      return yield* discoveryFailed(
        "No configured ID-token signing algorithms are supported by discovery metadata"
      )
    }

    let keySourceError: OAuthError.OAuthError | undefined

    const deferredJwks = Jwks.Jwks.of({
      resolve: (selection) =>
        withJwks(metadata.issuer, metadata.jwks_uri, (jwks) => jwks.resolve(selection)).pipe(
          Effect.catchCause((cause) =>
            Effect.failCause(
              Cause.map(cause, (error) => {
                if (OAuthError.isOAuthError(error)) {
                  keySourceError = error

                  return new JoseError.JoseError({
                    reason: new JoseError.KeySetUnavailable({
                      description: error.message,
                      cause: error
                    })
                  })
                }

                return error
              })
            )
          )
        )
    })

    return yield* verifyWithKeySetInternal(
      rawToken,
      header,
      metadata.issuer,
      policy,
      effective,
      input
    ).pipe(
      Effect.provideService(Jwks.Jwks, deferredJwks),
      Effect.provideService(Signature.Signature, signature),
      Effect.provideService(Digest.Digest, digest),
      Effect.catchCause((cause) => {
        const captured = keySourceError

        return captured === undefined
          ? Effect.failCause(cause)
          : Effect.failCause(Cause.map(cause, () => captured))
      })
    )
  })

  const verifyIdToken = ((
    idToken: string | Redacted.Redacted<string>,
    verifyOptions?: VerifyOptions<any>
  ) => verifyCore(idToken, verifyOptions)) as Verifier["Service"]["verify"]

  return Verifier.of({
    verify: verifyIdToken,
    verifyTransaction: makeVerifyTransaction(policy, verifyCore)
  })
})

/**
 * Verifies the ID token from a redeemed token set against its originating
 * {@link OAuth.Transaction} using the registered {@link Verifier} service.
 *
 * **Details**
 *
 * Symmetrical with {@link authorize} and `Grant.fromTransaction`: requires
 * `tokens.idToken` to be present (failing with `InvalidResponse` if omitted),
 * verifies `transaction.clientId` and optional `transaction.issuer` against
 * the verifier and discovery metadata, and forwards `nonce`, `maxAge`,
 * `requestedAt`, and `accessToken` automatically.
 *
 * @stability unstable
 * @category verification
 * @since 4.2.0
 */
export const verifyTransaction: {
  <S extends Schema.Constraint>(
    tokens: {
      readonly idToken?: string | Redacted.Redacted<string> | undefined
      readonly accessToken?: string | Redacted.Redacted<string> | undefined
    },
    transaction: {
      readonly issuer?: string | undefined
      readonly clientId: string
      readonly requestedAt: DateTime.Utc
      readonly nonce?: string | Redacted.Redacted<string> | undefined
      readonly maxAge?: Duration.Input | undefined
    },
    options: {
      readonly claims: S
      readonly code?: string | Redacted.Redacted<string> | undefined
      readonly requireCodeHash?: boolean | undefined
    }
  ): Effect.Effect<
    VerifiedIdToken<S["Type"]>,
    OAuthError.OAuthError,
    Verifier | S["DecodingServices"]
  >
  (
    tokens: {
      readonly idToken?: string | Redacted.Redacted<string> | undefined
      readonly accessToken?: string | Redacted.Redacted<string> | undefined
    },
    transaction: {
      readonly issuer?: string | undefined
      readonly clientId: string
      readonly requestedAt: DateTime.Utc
      readonly nonce?: string | Redacted.Redacted<string> | undefined
      readonly maxAge?: Duration.Input | undefined
    },
    options?: {
      readonly code?: string | Redacted.Redacted<string> | undefined
      readonly requireCodeHash?: boolean | undefined
    }
  ): Effect.Effect<VerifiedIdToken, OAuthError.OAuthError, Verifier>
} = Effect.fnUntraced(function*(
  tokens: {
    readonly idToken?: string | Redacted.Redacted<string> | undefined
    readonly accessToken?: string | Redacted.Redacted<string> | undefined
  },
  transaction: {
    readonly issuer?: string | undefined
    readonly clientId: string
    readonly requestedAt: DateTime.Utc
    readonly nonce?: string | Redacted.Redacted<string> | undefined
    readonly maxAge?: Duration.Input | undefined
  },
  options?: {
    readonly claims?: Schema.Constraint | undefined
    readonly code?: string | Redacted.Redacted<string> | undefined
    readonly requireCodeHash?: boolean | undefined
  }
): Effect.fn.Return<VerifiedIdToken<any>, OAuthError.OAuthError, Verifier> {
  const verifier = yield* Verifier

  return yield* (verifier.verifyTransaction(tokens, transaction, options as any) as Effect.Effect<
    VerifiedIdToken<any>,
    OAuthError.OAuthError
  >)
}) as any

/**
 * Layer that provides {@link Verifier} backed by lazy, scoped remote JWKS
 * resolution via {@link makeVerifierRemote}.
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layerVerifierRemote = (
  options: VerifierOptions & { readonly jwks?: Omit<Jwks.RemoteOptions, "url"> | undefined }
): Layer.Layer<
  Verifier,
  OAuthError.OAuthError,
  Discovery.Discovery | HttpClient.HttpClient | Signature.Signature | Digest.Digest
> => Layer.effect(Verifier, makeVerifierRemote(options))

/**
 * Starts an OpenID Connect authorization flow through the registered
 * {@link OAuth.Client} service.
 *
 * **Details**
 *
 * Ensures `"openid"` is included idempotently in `scopes`, resolves one
 * `nonce` (caller-supplied `options.nonce` or a fresh 256-bit random value),
 * generates a 256-bit `state` and optional PKCE `S256` pair (`pkce` defaults
 * to `true`, `requireAdvertisedPkce` defaults to `false`), and delegates to
 * `client.prepareAuthorization` so URL and transaction come from one metadata
 * snapshot.
 *
 * **Gotchas**
 *
 * `prompt: "login"` is an unverified front-channel parameter unless paired with
 * `{ prompt: "login", maxAge: 0 }` (or PAR).
 *
 * @stability unstable
 * @category authorization
 * @since 4.2.0
 */
export const authorize = Effect.fnUntraced(function*(
  options: Omit<OAuth.AuthorizeOptions, "scopes"> & {
    readonly scopes?: ReadonlyArray<string> | undefined
    readonly nonce?: string | Redacted.Redacted<string> | undefined
  }
): Effect.fn.Return<
  OAuth.Authorization,
  OAuthError.OAuthError,
  OAuth.Client | Digest.Digest | SecureRandom.SecureRandom
> {
  const client = yield* OAuth.Client
  const usePkce = options.pkce ?? true

  if (!usePkce && client.clientAuthName === "none") {
    return yield* V.invalidArgument("Public clients require PKCE")
  }

  const rawScopes = options.scopes ?? []
  const scopes = rawScopes.includes("openid") ? rawScopes : ["openid", ...rawScopes]

  const random = yield* SecureRandom.SecureRandom
  const stateBytes = yield* random.randomBytes(32)
  const state = Redacted.make(Base64Url.encode(stateBytes))

  let nonce: string | Redacted.Redacted<string>

  if (options.nonce !== undefined) {
    nonce = options.nonce
  } else {
    const nonceBytes = yield* random.randomBytes(32)

    nonce = Redacted.make(Base64Url.encode(nonceBytes))
  }

  const pkce = usePkce ? yield* Pkce.generate : undefined
  const { pkce: _pkce, scopes: _scopes, nonce: _nonce, ...rest } = options

  return yield* client.prepareAuthorization({
    ...rest,
    scopes,
    nonce,
    state,
    requireAdvertisedPkce: options.requireAdvertisedPkce ?? false,
    ...(pkce === undefined ? {} : { pkce })
  })
})

const isTokenChar = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x21 ||
  code === 0x23 ||
  code === 0x24 ||
  code === 0x25 ||
  code === 0x26 ||
  code === 0x27 ||
  code === 0x2a ||
  code === 0x2b ||
  code === 0x2d ||
  code === 0x2e ||
  code === 0x5e ||
  code === 0x5f ||
  code === 0x60 ||
  code === 0x7c ||
  code === 0x7e

const isQdTextChar = (code: number): boolean =>
  code === 0x09 ||
  code === 0x20 ||
  code === 0x21 ||
  (code >= 0x23 && code <= 0x5b) ||
  (code >= 0x5d && code <= 0x7e) ||
  (code >= 0x80 && code <= 0xff)

const isQuotedPairChar = (code: number): boolean =>
  code === 0x09 ||
  code === 0x20 ||
  (code >= 0x21 && code <= 0x7e) ||
  (code >= 0x80 && code <= 0xff)

const isToken68Char = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x2d ||
  code === 0x2e ||
  code === 0x5f ||
  code === 0x7e ||
  code === 0x2b ||
  code === 0x2f

const validBearerErrorCode = (value: string): boolean =>
  // oxlint-disable-next-line no-control-regex -- RFC 6750 §3 permits ASCII NQCHAR (0x20-0x21, 0x23-0x5B, 0x5D-0x7E) in quoted error values.
  value.length > 0 &&
  value.length <= 128 &&
  value.trim().length > 0 &&
  /^[\x20\x21\x23-\x5b\x5d-\x7e]+$/u.test(value)

// Strictly parses RFC 9110 §11.6.1 / RFC 6750 §3.1 WWW-Authenticate challenges
// for a single unambiguous Bearer `error` auth-param.
const parseBearerErrorCode = (header: string | null): string | undefined => {
  if (header === null || header.length === 0 || header.length > 4096) return undefined

  let index = 0
  const length = header.length
  let bearerError: string | undefined
  let sawBearerError = false

  const isSpace = (code: number): boolean => code === 0x20 || code === 0x09

  const skipSpaces = (): void => {
    while (index < length && isSpace(header.charCodeAt(index))) index++
  }

  const readToken = (): string => {
    const start = index

    while (index < length && isTokenChar(header.charCodeAt(index))) index++

    return header.slice(start, index)
  }

  const readQuotedString = (): string | undefined => {
    if (header.charAt(index) !== "\"") return undefined
    index++
    let result = ""

    while (index < length) {
      const code = header.charCodeAt(index)

      if (code === 0x5c) {
        index++
        if (index >= length) return undefined
        const escaped = header.charCodeAt(index)

        if (!isQuotedPairChar(escaped)) return undefined
        result += header.charAt(index)
        index++
        continue
      }
      if (code === 0x22) {
        index++

        return result
      }
      if (!isQdTextChar(code)) return undefined
      result += header.charAt(index)
      index++
    }

    return undefined
  }

  const readToken68 = (): boolean => {
    const start = index

    while (index < length && isToken68Char(header.charCodeAt(index))) index++
    if (index === start) return false
    while (index < length && header.charAt(index) === "=") index++

    return true
  }

  const peekIsToken68 = (): boolean => {
    let cursor = index

    while (cursor < length && isToken68Char(header.charCodeAt(cursor))) cursor++
    if (cursor === index) return false
    while (cursor < length && header.charAt(cursor) === "=") cursor++
    while (cursor < length && isSpace(header.charCodeAt(cursor))) cursor++

    return cursor >= length || header.charAt(cursor) === ","
  }

  const peekIsAuthParam = (): boolean => {
    let cursor = index

    while (cursor < length && isTokenChar(header.charCodeAt(cursor))) cursor++
    if (cursor === index) return false
    while (cursor < length && isSpace(header.charCodeAt(cursor))) cursor++

    return cursor < length && header.charAt(cursor) === "="
  }

  while (index < length) {
    skipSpaces()
    while (index < length && header.charAt(index) === ",") {
      index++
      skipSpaces()
    }
    if (index >= length) break

    const scheme = readToken()

    if (scheme.length === 0) return undefined
    if (index >= length) break

    const hadSpace = isSpace(header.charCodeAt(index))

    skipSpaces()
    if (index >= length) break
    if (header.charAt(index) === ",") {
      index++
      continue
    }
    if (!hadSpace) return undefined

    const isBearer = scheme.toLowerCase() === "bearer"

    if (peekIsToken68()) {
      if (isBearer || !readToken68()) return undefined
      skipSpaces()
      if (index < length && header.charAt(index) !== ",") return undefined
      if (index < length) index++
      continue
    }

    if (!peekIsAuthParam()) return undefined

    while (index < length) {
      const name = readToken()

      if (name.length === 0) return undefined
      skipSpaces()
      if (index >= length || header.charAt(index) !== "=") return undefined
      index++
      skipSpaces()
      if (index >= length) return undefined

      const isQuoted = header.charAt(index) === "\""
      const value = isQuoted ? readQuotedString() : readToken()

      if (value === undefined || (!isQuoted && value.length === 0)) return undefined
      if (isBearer && name.toLowerCase() === "error") {
        if (sawBearerError || !validBearerErrorCode(value)) return undefined
        sawBearerError = true
        bearerError = value
      }

      skipSpaces()
      if (index >= length) break
      if (header.charAt(index) !== ",") return undefined
      index++
      skipSpaces()
      while (index < length && header.charAt(index) === ",") {
        index++
        skipSpaces()
      }
      if (index >= length || !peekIsAuthParam()) break
    }
  }

  return bearerError
}

/**
 * Fetches claims from an explicit `userInfoEndpoint` or the discovered OIDC
 * UserInfo endpoint.
 *
 * **Details**
 *
 * When binding UserInfo to an ID token, pass `expectedSubject: identity.subject`
 * so `sub` is verified per OIDC Core 1.0 §5.3.2 to prevent token substitution.
 * `expectedSubject` may be omitted when querying UserInfo with a standalone
 * OAuth access token. Pass `claims` (for example {@link StandardClaims}) to
 * decode the returned claims with a `Schema`.
 *
 * Requires an HTTP `200` `application/json` object response and does not
 * require `iss` or `aud` on JSON UserInfo responses. HTTP `401` or `403` with
 * a conformant `WWW-Authenticate: Bearer error="..."` challenge fails with
 * `EndpointError` (`endpoint: "userinfo"`); `5xx` and transport faults fail
 * with `TransportFailed` (`endpoint: "userinfo"`).
 *
 * @stability unstable
 * @category userinfo
 * @since 4.2.0
 */
export const fetchUserInfo: {
  <S extends Schema.Constraint>(options: {
    readonly userInfoEndpoint: string
    readonly accessToken: string | Redacted.Redacted<string>
    readonly expectedSubject?: string | undefined
    readonly claims: S
    readonly timeout?: Duration.Input | undefined
    readonly maxResponseBytes?: number | undefined
  }): Effect.Effect<
    Redacted.Redacted<S["Type"]>,
    OAuthError.OAuthError,
    HttpClient.HttpClient | S["DecodingServices"]
  >
  (options: {
    readonly userInfoEndpoint: string
    readonly accessToken: string | Redacted.Redacted<string>
    readonly expectedSubject?: string | undefined
    readonly timeout?: Duration.Input | undefined
    readonly maxResponseBytes?: number | undefined
  }): Effect.Effect<
    Redacted.Redacted<Readonly<Record<string, Schema.Json>>>,
    OAuthError.OAuthError,
    HttpClient.HttpClient
  >
  <S extends Schema.Constraint>(options: {
    readonly accessToken: string | Redacted.Redacted<string>
    readonly expectedSubject?: string | undefined
    readonly claims: S
    readonly timeout?: Duration.Input | undefined
    readonly maxResponseBytes?: number | undefined
  }): Effect.Effect<
    Redacted.Redacted<S["Type"]>,
    OAuthError.OAuthError,
    Discovery.Discovery | HttpClient.HttpClient | S["DecodingServices"]
  >
  (options: {
    readonly accessToken: string | Redacted.Redacted<string>
    readonly expectedSubject?: string | undefined
    readonly timeout?: Duration.Input | undefined
    readonly maxResponseBytes?: number | undefined
  }): Effect.Effect<
    Redacted.Redacted<Readonly<Record<string, Schema.Json>>>,
    OAuthError.OAuthError,
    Discovery.Discovery | HttpClient.HttpClient
  >
} = Effect.fnUntraced(function*(options: {
  readonly userInfoEndpoint?: string | undefined
  readonly accessToken: string | Redacted.Redacted<string>
  readonly expectedSubject?: string | undefined
  readonly claims?: Schema.Constraint | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxResponseBytes?: number | undefined
}): Effect.fn.Return<
  Redacted.Redacted<any>,
  OAuthError.OAuthError,
  Discovery.Discovery | HttpClient.HttpClient
> {
  const token = yield* V.revealString(
    options.accessToken,
    () => V.invalidArgument("Invalid bearer access token")
  ).pipe(
    Effect.flatMap((value) =>
      V.decode(V.Bearer, Redacted.make(value), () => V.invalidArgument("Invalid bearer access token"))
    ),
    Effect.flatMap((redacted) => V.reveal(redacted, () => V.invalidArgument("Invalid bearer access token")))
  )

  const expectedSubject = options.expectedSubject === undefined
    ? undefined
    : yield* V.configuration(V.text(1024), options.expectedSubject, "Invalid expectedSubject")

  const timeoutMs = yield* V.positiveFiniteMillis("timeout", options.timeout ?? "5 seconds")

  const maxResponseBytes = yield* V.positiveInteger(
    "maxResponseBytes",
    options.maxResponseBytes ?? 131072
  )

  let userInfoEndpoint: string

  if (options.userInfoEndpoint !== undefined) {
    userInfoEndpoint = yield* V.configuration(
      V.Endpoint,
      options.userInfoEndpoint,
      "Invalid userInfoEndpoint"
    )
  } else {
    const discovery = yield* Discovery.Discovery
    const metadata = yield* discovery.resolve

    if (metadata.userinfo_endpoint === undefined) {
      return yield* discoveryFailed("Discovery metadata does not include userinfo_endpoint")
    }
    if (!V.isValidEndpoint(metadata.userinfo_endpoint)) {
      return yield* discoveryFailed("Discovery metadata userinfo_endpoint is invalid")
    }
    if (!V.endpointMatchesIssuer(metadata.issuer, metadata.userinfo_endpoint)) {
      return yield* discoveryFailed(
        "Discovery metadata userinfo_endpoint scheme does not match issuer"
      )
    }
    userInfoEndpoint = metadata.userinfo_endpoint
  }

  const http = yield* HttpClient.HttpClient

  const request = HttpClientRequest.get(new URL(userInfoEndpoint).href).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("authorization", `Bearer ${token}`)
  )

  const response = yield* Transport.request(
    http,
    request,
    { timeoutMs, maxResponseBytes },
    "userinfo"
  )

  if (response.status === 401 || response.status === 403) {
    const bearerError = parseBearerErrorCode(response.wwwAuthenticate)

    if (bearerError !== undefined) {
      return yield* new OAuthError.OAuthError({
        reason: new OAuthError.EndpointError({
          endpoint: "userinfo",
          status: response.status,
          ...V.normalizeOAuthErrorCode(bearerError)
        })
      })
    }

    return yield* new OAuthError.OAuthError({
      reason: new OAuthError.InvalidResponse({
        endpoint: "userinfo",
        status: response.status,
        description: "UserInfo authorization error lacked a conformant Bearer error code"
      })
    })
  }

  if (response.status !== 200) {
    return yield* new OAuthError.OAuthError({
      reason: new OAuthError.InvalidResponse({
        endpoint: "userinfo",
        status: response.status,
        description: "Unexpected UserInfo response status"
      })
    })
  }

  const document = yield* Transport.json(response, "userinfo")

  const body = yield* V.reveal(
    document.body,
    () =>
      new OAuthError.OAuthError({
        reason: new OAuthError.InvalidResponse({
          endpoint: "userinfo",
          status: response.status,
          description: "UserInfo response body is unavailable"
        })
      })
  )

  if (!V.isBoundedJsonObject(body, true)) {
    return yield* new OAuthError.OAuthError({
      reason: new OAuthError.InvalidResponse({
        endpoint: "userinfo",
        status: response.status,
        description: "UserInfo response body is not a safe JSON object"
      })
    })
  }

  const subject = yield* V.decode(
    Schema.Struct({ sub: V.text(1024) }),
    body,
    () =>
      new OAuthError.OAuthError({
        reason: new OAuthError.InvalidResponse({
          endpoint: "userinfo",
          status: response.status,
          description: "UserInfo response is missing a valid sub claim"
        })
      })
  )

  if (expectedSubject !== undefined && subject.sub !== expectedSubject) {
    return yield* tokenFailed("subjectMismatch")
  }

  const decoded: unknown = options.claims === undefined
    ? body
    : yield* (Schema.decodeUnknownEffect(options.claims)(body, { reportInput: false }) as Effect.Effect<
      unknown,
      Schema.SchemaError
    >).pipe(
      Effect.mapError(() =>
        new OAuthError.OAuthError({
          reason: new OAuthError.InvalidResponse({
            endpoint: "userinfo",
            status: response.status,
            description: "UserInfo response did not match claims schema"
          })
        })
      )
    )

  return Redacted.make(decoded)
}) as any
