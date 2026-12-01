/**
 * OAuth 2.1 / OpenID Connect client authentication methods.
 *
 * Built-in methods cover public clients ({@link none}), HTTP Basic
 * ({@link secretBasic}), form-body secrets ({@link secretPost}), and RFC 10070
 * JWT client assertions ({@link secretJwt} and {@link privateKeyJwt}).
 * External callers can define custom methods with {@link make}, defer method
 * creation behind a fixed registered method name with {@link unwrap}, or apply
 * and finalize a method around a custom request encoder with
 * {@link withPreparedRequest}.
 *
 * **Gotchas**
 *
 * {@link secretJwt} and {@link privateKeyJwt} follow RFC 10070 §4 by default:
 * `aud` is the single issuer string `request.issuer` (never an array), `typ`
 * defaults to `"client-authentication+jwt"` (pass `header: { typ: undefined }`
 * to omit it for legacy RFC 7523 servers), `jti` carries 128 random bits, and
 * `lifetime` defaults to `"60 seconds"` (capped at `"1 hour"`, rounded up to
 * whole seconds). Legacy servers that require the token-endpoint URL as `aud`
 * must configure `audience: (req) => req.endpoint` explicitly.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import type * as Mac from "../crypto/Mac.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import type * as Signature from "../crypto/Signature.ts"
import type * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Base64 from "../encoding/Base64.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as Jwk from "../jose/Jwk.ts"
import type * as Jws from "../jose/Jws.ts"
import * as Jwt from "../jose/Jwt.ts"
import * as Predicate from "../Predicate.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as InternalClientAuth from "./internal/clientAuth.ts"
import * as V from "./internal/validation.ts"
import * as OAuthError from "./OAuthError.ts"

const TypeId = InternalClientAuth.TypeId

const jwtBearerAssertionType = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
const defaultAssertionTyp = "client-authentication+jwt"
const maxAssertionLifetimeMs = 3_600_000
const utf8Encoder = new TextEncoder()

const forbiddenAuthHeaders: ReadonlySet<string> = new Set([
  "cookie",
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "upgrade",
  "trailer",
  "te",
  "traceparent",
  "tracestate",
  "baggage"
])

const coreAssertionClaims: ReadonlySet<string> = new Set(["iss", "sub", "aud", "jti", "iat", "exp"])
const headerNamePattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/
// oxlint-disable-next-line no-control-regex -- Reject control characters in auth form field names.
const controlChars = /[\r\n\u0000-\u001f\u007f]/u

/**
 * Context passed to a client authentication method when preparing a token or
 * revocation request. `issuer` is optional for pure OAuth 2.0 endpoints without
 * an authorization-server issuer identifier.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Request {
  readonly clientId: string
  readonly endpoint: string
  readonly issuer?: string | undefined
}

/**
 * Headers and form fields emitted by a client authentication method.
 *
 * **Details**
 *
 * Credential values stay wrapped in `Redacted<string>` until wire encoding.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Applied {
  readonly headers: Readonly<Record<string, string | Redacted.Redacted<string>>>
  readonly form: ReadonlyArray<readonly [string, string | Redacted.Redacted<string>]>
}

/**
 * Validated, revealed headers and ordered request parameters produced by
 * {@link withPreparedRequest} for wire encoding.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface PreparedRequest {
  readonly headers: Readonly<Record<string, string>>
  readonly parameters: ReadonlyArray<readonly [string, string]>
}

/**
 * A client authentication method whose `name` matches the registered OAuth
 * authentication method identifier and whose `apply` effect prepares request
 * credentials requiring `R`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Method<out R = never> {
  readonly [TypeId]: typeof TypeId
  readonly name: string
  readonly apply: (request: Request) => Effect.Effect<Applied, OAuthError.OAuthError, R>
}

/**
 * Options for RFC 10070 JWT client assertions ({@link secretJwt} and
 * {@link privateKeyJwt}).
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface JwtAssertionOptions<
  H extends object & { readonly [P in keyof H]: Schema.Json | undefined } = Jws.Header
> {
  /** Single audience string. Defaults to `request.issuer` per RFC 10070 §4. */
  readonly audience?: string | ((request: Request) => string) | undefined
  /** Assertion lifetime (positive, finite, `<= 1 hour`). Defaults to `"60 seconds"`. */
  readonly lifetime?: Duration.Input | undefined
  /**
   * Protected header parameters. `typ` defaults to `"client-authentication+jwt"`;
   * pass `{ typ: undefined }` to omit `typ` for legacy RFC 7523 servers.
   */
  readonly header?: (Jws.Header & H) | undefined
  /**
   * Additional custom claims merged into the client assertion payload. Cannot
   * override `iss`, `sub`, `aud`, `jti`, `iat`, or `exp`.
   */
  readonly claims?: Readonly<Record<string, Schema.Json>> | undefined
}

const AssertionClaims = Schema.StructWithRest(
  Schema.Struct({
    iss: Schema.NonEmptyString,
    sub: Schema.NonEmptyString,
    aud: Schema.NonEmptyString,
    jti: Schema.NonEmptyString,
    iat: Schema.Finite,
    exp: Schema.Finite
  }),
  [Schema.Record(Schema.String, Schema.Json)]
)

const clientAuthFailed = (description: string, cause?: unknown): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.ClientAuthFailed({
      description,
      ...(cause === undefined ? {} : { cause })
    })
  })

// RFC 6749 Appendix B: encode client credentials before joining with the colon.
// Adapted from oauth4webapi 3.8.8 src/index.ts::formUrlEncode (MIT, Filip Skokan).
// Exact source commit and license: ../THIRD_PARTY_NOTICES.md.
const basicComponent = (value: string): string =>
  encodeURIComponent(value).replace(
    /[-_.!~*'()]|%20/gu,
    (part) => part === "%20" ? "+" : `%${part.charCodeAt(0).toString(16).toUpperCase()}`
  )

const validateRequest = Effect.fnUntraced(function*(
  request: Request
): Effect.fn.Return<Request, OAuthError.OAuthError> {
  const clientId = yield* V.configuration(V.text(1024), request.clientId, "Invalid OAuth clientId")
  const endpoint = yield* V.configuration(V.Endpoint, request.endpoint, "Invalid OAuth endpoint")
  const issuer = request.issuer === undefined
    ? undefined
    : yield* V.configuration(V.Issuer, request.issuer, "Invalid OAuth issuer")

  return issuer === undefined ? { clientId, endpoint } : { clientId, endpoint, issuer }
})

const revealClientSecret = (
  secret: string | Redacted.Redacted<string>,
  maxLength: number
): Effect.Effect<string, OAuthError.OAuthError> =>
  V.revealString(
    secret,
    () => clientAuthFailed("Client secret is unavailable")
  ).pipe(
    Effect.filterOrFail(
      (value) => value.length > 0 && value.length <= maxLength,
      () => V.invalidArgument("Client secret must be a non-empty string")
    )
  )

const resolveAudience = Effect.fnUntraced(function*(
  audience: string | ((request: Request) => string) | undefined,
  request: Request
): Effect.fn.Return<string, OAuthError.OAuthError> {
  if (audience === undefined) {
    if (request.issuer === undefined) {
      return yield* V.invalidArgument(
        "JWT assertion requires an explicit audience when request.issuer is omitted"
      )
    }

    return request.issuer
  }

  const value = Predicate.isFunction(audience)
    ? yield* Effect.try({
      try: () => audience(request),
      catch: (cause) => clientAuthFailed("Could not resolve JWT assertion audience", cause)
    })
    : audience

  if (value.length === 0 || value.length > 2048) {
    return yield* V.invalidArgument("JWT assertion audience must be a single non-empty string")
  }

  return value
})

const resolveAssertionHeader = Effect.fnUntraced(function*(
  header: (Jws.Header & Record<string, Schema.Json | undefined>) | undefined
): Effect.fn.Return<Jws.Header & Record<string, Schema.Json | undefined>, OAuthError.OAuthError> {
  if (header === undefined) {
    return { typ: defaultAssertionTyp }
  }

  if (
    header.alg !== undefined ||
    Object.hasOwn(header, "crit") ||
    Object.hasOwn(header, "b64")
  ) {
    return yield* V.invalidArgument("JWT assertion header cannot override alg, crit, or b64")
  }

  const resolved: Record<string, Schema.Json | undefined> = {}

  for (const [key, value] of Object.entries(header)) {
    if (value === undefined) continue
    resolved[key] = value
  }

  if (
    resolved.typ !== undefined &&
    (typeof resolved.typ !== "string" || resolved.typ.length === 0 || resolved.typ.length > 256)
  ) {
    return yield* V.invalidArgument("JWT assertion header typ must be a non-empty string")
  }

  if (
    resolved.kid !== undefined &&
    (typeof resolved.kid !== "string" || resolved.kid.length === 0 || resolved.kid.length > 256)
  ) {
    return yield* V.invalidArgument("JWT assertion header kid must be a non-empty string")
  }

  if (
    resolved.cty !== undefined &&
    (typeof resolved.cty !== "string" || resolved.cty.length === 0 || resolved.cty.length > 256)
  ) {
    return yield* V.invalidArgument("JWT assertion header cty must be a non-empty string")
  }

  if (!Object.hasOwn(header, "typ")) {
    resolved.typ = defaultAssertionTyp
  }

  return resolved as Jws.Header & Record<string, Schema.Json | undefined>
})

const signClientAssertion = Effect.fnUntraced(function*<K extends Jwk.SigningKey>(
  key: K,
  request: Request,
  options: JwtAssertionOptions<Record<string, Schema.Json | undefined>> | undefined
): Effect.fn.Return<
  Applied,
  OAuthError.OAuthError,
  Jws.KeyRequirements<K> | SecureRandom.SecureRandom
> {
  const validated = yield* validateRequest(request)
  const audience = yield* resolveAudience(options?.audience, validated)
  const lifetimeMs = yield* V.positiveFiniteMillis("lifetime", options?.lifetime ?? "60 seconds")

  if (lifetimeMs > maxAssertionLifetimeMs) {
    return yield* V.invalidArgument("JWT assertion lifetime must not exceed 1 hour")
  }

  const header = yield* resolveAssertionHeader(options?.header)

  if (options?.claims !== undefined) {
    for (const claimKey of Object.keys(options.claims)) {
      if (coreAssertionClaims.has(claimKey)) {
        return yield* V.invalidArgument(`JWT assertion claims cannot override ${claimKey}`)
      }
    }
  }

  const random = yield* SecureRandom.SecureRandom
  const jtiBytes = yield* random.randomBytes(16)
  const jti = Base64Url.encode(jtiBytes)

  jtiBytes.fill(0)

  const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000)
  const exp = iat + Math.ceil(lifetimeMs / 1000)

  if (!Number.isSafeInteger(exp) || exp <= iat) {
    return yield* V.invalidArgument("JWT assertion lifetime produces an invalid expiration")
  }

  const assertion = yield* Jwt.sign(
    AssertionClaims,
    {
      ...options?.claims,
      iss: validated.clientId,
      sub: validated.clientId,
      aud: audience,
      jti,
      iat,
      exp
    },
    key,
    header
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.failCause(
        Cause.map(cause, (error) => clientAuthFailed("Could not sign JWT client assertion", error))
      )
    )
  )

  InternalClientAuth.registerEphemeral(assertion)

  return {
    headers: {},
    form: [
      ["client_id", validated.clientId],
      ["client_assertion_type", jwtBearerAssertionType],
      ["client_assertion", assertion]
    ]
  }
})

const prepareApplied = Effect.fnUntraced(function*(
  applied: Applied,
  baseParameters: ReadonlyArray<readonly [string, string]>,
  forbidGrantType: boolean,
  authPosition: "append" | "prepend"
): Effect.fn.Return<PreparedRequest, OAuthError.OAuthError> {
  const headers: Record<string, string> = {}
  const seenHeaders = new Set<string>()

  for (const [name, rawValue] of Object.entries(applied.headers)) {
    const lower = name.toLowerCase()

    if (
      !headerNamePattern.test(name) ||
      forbiddenAuthHeaders.has(lower) ||
      seenHeaders.has(lower)
    ) {
      return yield* clientAuthFailed("Client authentication method emitted a disallowed header")
    }

    const headerValue = yield* V.revealString(
      rawValue,
      () => clientAuthFailed("Client authentication header credential is unavailable")
    )

    if (/[\r\n]/u.test(headerValue)) {
      return yield* clientAuthFailed(
        "Client authentication header value contains control characters"
      )
    }

    seenHeaders.add(lower)
    headers[name] = headerValue
  }

  const reservedBaseKeys = new Set<string>()

  for (const [key] of baseParameters) {
    reservedBaseKeys.add(key.toLowerCase())
  }

  const authParameters: Array<readonly [string, string]> = []

  for (const [key, value] of applied.form) {
    if (key.length === 0 || key.length > 256 || controlChars.test(key)) {
      return yield* clientAuthFailed("Client authentication method emitted an invalid form field")
    }

    const lower = key.toLowerCase()

    if ((forbidGrantType && lower === "grant_type") || reservedBaseKeys.has(lower)) {
      return yield* clientAuthFailed(
        forbidGrantType
          ? "Client authentication method cannot override grant parameters"
          : "Client authentication method cannot override revocation parameters"
      )
    }

    const revealed = yield* V.revealString(
      value,
      () => clientAuthFailed("Client authentication form credential is unavailable")
    )

    authParameters.push([key, revealed])
  }

  const parameters: ReadonlyArray<readonly [string, string]> = authPosition === "prepend"
    ? [...authParameters, ...baseParameters]
    : [...baseParameters, ...authParameters]

  return { headers, parameters }
})

/**
 * Applies `method` to `request`, validates and merges its headers and form
 * fields with `baseParameters`, runs `encode`, and wipes any per-request
 * `Redacted` credentials produced by built-in methods on every exit.
 *
 * **Details**
 *
 * Restores caller interruptibility around both `method.apply` and `encode`,
 * masking only the handoff from an acquired `Applied` result to its cleanup
 * finalizer. Caller-owned `Redacted` handles returned by custom {@link make}
 * methods are left untouched.
 *
 * **Example** (Preparing an authenticated token request)
 *
 * ```ts import.meta.vitest
 * import { Effect, Redacted } from "effect"
 * import { ClientAuth } from "effect/oauth"
 *
 * const authHeader = await Effect.runPromise(
 *   ClientAuth.withPreparedRequest(
 *     ClientAuth.secretBasic(Redacted.make("client-secret")),
 *     { clientId: "client-id", endpoint: "https://issuer.example/token" },
 *     [["grant_type", "client_credentials"]],
 *     (prepared) => Effect.succeed(prepared.headers.authorization)
 *   )
 * )
 * authHeader.startsWith("Basic ") // => true
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.2.0
 */
export const withPreparedRequest = <A, E, R, R2>(
  method: Method<R>,
  request: Request,
  baseParameters: ReadonlyArray<readonly [string, string]>,
  encode: (prepared: PreparedRequest) => Effect.Effect<A, E, R2>,
  options?: {
    readonly forbidGrantType?: boolean | undefined
    readonly authPosition?: "append" | "prepend" | undefined
  }
): Effect.Effect<A, OAuthError.OAuthError | E, R | R2> => {
  const forbidGrantType = options?.forbidGrantType ?? true
  const authPosition = options?.authPosition ?? "append"

  return Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(
      restore(method.apply(request)),
      (applied) =>
        restore(
          Effect.flatMap(
            prepareApplied(applied, baseParameters, forbidGrantType, authPosition),
            encode
          )
        ).pipe(Effect.ensuring(Effect.sync(() => InternalClientAuth.wipeApplied(applied))))
    )
  )
}

/**
 * Constructs a custom client authentication method with the registered method
 * name `name`.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const make = <R = never>(
  name: string,
  apply: (request: Request) => Effect.Effect<Applied, OAuthError.OAuthError, R>
): Method<R> => ({
  [TypeId]: TypeId,
  name,
  apply
})

/**
 * Defers resolution of a {@link Method} behind a fixed synchronous method
 * `name`.
 *
 * **Details**
 *
 * The bound `name` is known before any credentials are minted so public-client
 * PKCE enforcement and `client_credentials` guards evaluate without running
 * `effect`. On each `apply`, the resolved method's `name` must match `name`;
 * `OAuthError` failures from resolution or application are preserved, and other
 * typed resolution failures are wrapped in `ClientAuthFailed` with `cause`.
 *
 * @stability unstable
 * @category combinators
 * @since 4.2.0
 */
export const unwrap = <R1 = never, E = never, R2 = never>(
  name: string,
  effect: Effect.Effect<Method<R1>, E, R2>
): Method<R1 | R2> =>
  make(
    name,
    Effect.fnUntraced(function*(
      request: Request
    ): Effect.fn.Return<Applied, OAuthError.OAuthError, R1 | R2> {
      if (name.length === 0 || name.length > 64) {
        return yield* V.invalidArgument("Invalid client authentication method name")
      }

      const resolved = yield* effect.pipe(
        Effect.catchCause((cause) =>
          Effect.failCause(
            Cause.map(cause, (error) =>
              OAuthError.isOAuthError(error)
                ? error
                : clientAuthFailed("Could not resolve client authentication method", error))
          )
        )
      )

      if (resolved.name !== name) {
        return yield* clientAuthFailed(
          "Resolved client authentication method does not match expected name"
        )
      }

      return yield* resolved.apply(request)
    })
  )

/**
 * Public-client authentication (`name: "none"`), sending `client_id` in the
 * form body with no client secret.
 *
 * @stability unstable
 * @category methods
 * @since 4.2.0
 */
export const none: Method<never> = make("none", (request) =>
  Effect.map(validateRequest(request), (validated) => ({
    headers: {},
    form: [["client_id", validated.clientId]]
  })))

/**
 * HTTP Basic client authentication (`name: "client_secret_basic"`), encoding
 * `client_id` and `secret` per RFC 6749 Appendix B in the `Authorization`
 * header.
 *
 * @stability unstable
 * @category methods
 * @since 4.2.0
 */
export const secretBasic = (secret: string | Redacted.Redacted<string>): Method<never> =>
  make(
    "client_secret_basic",
    Effect.fnUntraced(function*(
      request: Request
    ): Effect.fn.Return<Applied, OAuthError.OAuthError> {
      const validated = yield* validateRequest(request)
      const revealed = yield* revealClientSecret(secret, 4096)

      const credential = yield* Effect.try({
        try: () => Base64.encode(`${basicComponent(validated.clientId)}:${basicComponent(revealed)}`),
        catch: (cause) => clientAuthFailed("Could not encode HTTP Basic client credentials", cause)
      })

      return {
        headers: { authorization: InternalClientAuth.makeEphemeral(`Basic ${credential}`) },
        form: []
      }
    })
  )

/**
 * Form-body client secret authentication (`name: "client_secret_post"`),
 * sending `client_id` and `client_secret` in the request body.
 *
 * @stability unstable
 * @category methods
 * @since 4.2.0
 */
export const secretPost = (secret: string | Redacted.Redacted<string>): Method<never> =>
  make(
    "client_secret_post",
    Effect.fnUntraced(function*(
      request: Request
    ): Effect.fn.Return<Applied, OAuthError.OAuthError> {
      const validated = yield* validateRequest(request)
      const revealed = yield* revealClientSecret(secret, 8192)

      return {
        headers: {},
        form: [
          ["client_id", validated.clientId],
          ["client_secret", InternalClientAuth.makeEphemeral(revealed)]
        ]
      }
    })
  )

/**
 * Symmetric JWT client assertion authentication (`name: "client_secret_jwt"`)
 * per RFC 10070 §4 and OIDC Core §9.
 *
 * **Details**
 *
 * Accepts either a pre-imported `Jwk.SecretKey<Jwk.HmacAlgorithm>` or a raw
 * `string | Redacted<string>` client secret imported as UTF-8 octets with
 * `options.algorithm ?? "HS256"`. Per RFC 7518 §3.2, `HS256`, `HS384`, and
 * `HS512` require at least 32, 48, and 64 UTF-8 bytes respectively; prefer
 * pre-importing with `Jwk.importSecret` for eager startup validation and to
 * avoid re-importing the key on every request.
 *
 * @stability unstable
 * @category methods
 * @since 4.2.0
 */
export const secretJwt = <
  H extends object & { readonly [P in keyof H]: Schema.Json | undefined } = Jws.Header
>(
  secret: string | Redacted.Redacted<string> | Jwk.SecretKey<Jwk.HmacAlgorithm>,
  options?: JwtAssertionOptions<H> & { readonly algorithm?: Jwk.HmacAlgorithm | undefined }
): Method<Mac.Mac | SecureRandom.SecureRandom> =>
  make(
    "client_secret_jwt",
    Effect.fnUntraced(function*(
      request: Request
    ): Effect.fn.Return<Applied, OAuthError.OAuthError, Mac.Mac | SecureRandom.SecureRandom> {
      if (typeof secret !== "string" && !Redacted.isRedacted(secret)) {
        if (options?.algorithm !== undefined && options.algorithm !== secret.algorithm) {
          return yield* V.invalidArgument(
            "secretJwt options.algorithm does not match the provided secret key"
          )
        }

        return yield* signClientAssertion(secret, request, options)
      }

      const algorithm = options?.algorithm ?? "HS256"
      const revealed = yield* revealClientSecret(secret, 8192)
      const bytes = utf8Encoder.encode(revealed)

      const jwkSecret = Redacted.make({
        kty: "oct" as const,
        alg: algorithm,
        k: Base64Url.encode(bytes)
      })

      const key = yield* Jwk.importSecret(jwkSecret, algorithm).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            bytes.fill(0)
            Redacted.wipeUnsafe(jwkSecret)
          })
        ),
        Effect.catchCause((cause) =>
          Effect.failCause(
            Cause.map(cause, (error) => clientAuthFailed("Could not import client secret for JWT assertion", error))
          )
        )
      )

      return yield* signClientAssertion(key, request, options)
    })
  )

/**
 * Asymmetric JWT client assertion authentication (`name: "private_key_jwt"`)
 * per RFC 10070 §4.
 *
 * @stability unstable
 * @category methods
 * @since 4.2.0
 */
export const privateKeyJwt = <
  H extends object & { readonly [P in keyof H]: Schema.Json | undefined } = Jws.Header
>(
  key: Jwk.PrivateKey,
  options?: JwtAssertionOptions<H>
): Method<Signature.Signature | SecureRandom.SecureRandom> =>
  make(
    "private_key_jwt",
    Effect.fnUntraced(function*(
      request: Request
    ): Effect.fn.Return<
      Applied,
      OAuthError.OAuthError,
      Signature.Signature | SecureRandom.SecureRandom
    > {
      return yield* signClientAssertion(key, request, options)
    })
  )
