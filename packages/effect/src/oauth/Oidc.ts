/**
 * An OpenID Connect client: the OAuth client from `OAuth`, plus ID token
 * verification and UserInfo.
 *
 * The {@link Client} service has every `OAuth.Client` method. Its
 * `authorize` requests the `openid` scope with a fresh `nonce`, `callback`
 * verifies the ID token against the transaction, and `refresh` verifies a
 * returned ID token. {@link layer} provides the service under both tags, so
 * code that needs only `OAuth.Client` works unchanged.
 *
 * ID tokens are verified with `Jwt.verifyWithKeySet` against the server's
 * `jwks_uri`, which must be HTTPS. Remote key set and UserInfo requests
 * disable redirects. Pass `jwks` to use another key set.
 *
 * **Example** (Signing in)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { ClientAuth, type OAuth, Oidc } from "effect/oauth"
 *
 * const Google = Oidc.layer({
 *   issuer: "https://accounts.google.com",
 *   clientId: "client-id",
 *   clientAuth: ClientAuth.secretBasic("client-secret")
 * })
 *
 * // Redirect the browser to `url` and store `transaction` until the callback.
 * const start = Oidc.Client.use((client) =>
 *   client.authorize({ redirectUri: "https://app.example/callback", scopes: ["email"] })
 * )
 *
 * const finish = (callbackUrl: string, transaction: OAuth.Transaction) =>
 *   Oidc.Client.use((client) => client.callback(transaction, callbackUrl)).pipe(
 *     Effect.map(({ claims }) => claims.sub)
 *   )
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Clock from "../Clock.ts"
import type * as Config from "../Config.ts"
import * as Context from "../Context.ts"
import * as Digest from "../crypto/Digest.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as Signature from "../crypto/Signature.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as HttpClient from "../http/HttpClient.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import { unwrap } from "../http/internal/urlParams.ts"
import * as UrlParams from "../http/UrlParams.ts"
import type * as Jwk from "../jose/Jwk.ts"
import * as Jwks from "../jose/Jwks.ts"
import * as Jwt from "../jose/Jwt.ts"
import * as Layer from "../Layer.ts"
import type * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as Scope from "../Scope.ts"
import type * as Dpop from "./Dpop.ts"
import { fromConfig } from "./internal/config.ts"
import {
  cacheSuccess,
  dpopNonce,
  fail,
  hasDpopNonceChallenge,
  httpFailure,
  isRecord,
  matchesIssuer,
  nonceCache,
  noRedirect,
  readJson,
  requestFailed,
  reservedParameter,
  unsupported,
  utf8,
  verificationFailed
} from "./internal/utils.ts"
import * as OAuth from "./OAuth.ts"
import * as OAuthError from "./OAuthError.ts"

const IdTokenClaimsSchema = Schema.StructWithRest(
  Schema.Struct({
    iss: Schema.String,
    sub: Schema.String,
    aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
    exp: Schema.Finite,
    iat: Schema.Finite,
    auth_time: Schema.optionalKey(Schema.Finite),
    nonce: Schema.optionalKey(Schema.String),
    azp: Schema.optionalKey(Schema.String),
    at_hash: Schema.optionalKey(Schema.String)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

/**
 * The claims of a verified ID token. Claims other than the protocol claims
 * are not validated; decode them with {@link StandardClaims} or your own
 * schema.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type IdTokenClaims = typeof IdTokenClaimsSchema.Type

/**
 * A UserInfo response.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface UserInfo {
  readonly sub: string
  readonly [claim: string]: unknown
}

/**
 * Decodes standard OpenID Connect claims from an ID token or UserInfo
 * response. Requires `sub`; profile claims are optional.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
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
  updated_at: Schema.optionalKey(Schema.Finite)
})

/**
 * The standard OpenID Connect profile claims.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type StandardClaims = typeof StandardClaims.Type

/**
 * Service for one OpenID Provider and client registration. It has every
 * `OAuth.Client` method.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class Client extends Context.Service<
  Client,
  Omit<OAuth.Client["Service"], "authorize" | "verifyCallback" | "callback" | "refresh"> & {
    /**
     * Builds an OAuth authorization URL with the `openid` scope and a
     * fresh `nonce`. `maxAge` is sent as `max_age` and checked against the
     * ID token's `auth_time`.
     */
    readonly authorize: (options: {
      readonly redirectUri: string
      readonly scopes?: ReadonlyArray<string> | undefined
      readonly maxAge?: Duration.Input | undefined
      readonly dpop?: Dpop.Signer | undefined
      readonly parameters?: UrlParams.Input | undefined
    }) => Effect.Effect<{ readonly url: URL; readonly transaction: OAuth.Transaction }, OAuthError.OAuthError>
    /**
     * Checks the callback (requiring the transaction to carry a `nonce`) and
     * returns the authorization code without sending a token request.
     */
    readonly verifyCallback: (
      transaction: OAuth.Transaction,
      params: OAuth.CallbackInput,
      options?: { readonly dpop?: Dpop.Signer | undefined }
    ) => Effect.Effect<{ readonly code: string }, OAuthError.OAuthError>
    /**
     * Checks the callback (requiring the transaction to carry a `nonce`) and
     * redeems the code, then requires an ID token issued to the transaction's
     * client and verifies it against the transaction.
     */
    readonly callback: (
      transaction: OAuth.Transaction,
      params: OAuth.CallbackInput,
      options?: { readonly dpop?: Dpop.Signer | undefined }
    ) => Effect.Effect<OAuth.Tokens & { readonly claims: IdTokenClaims }, OAuthError.OAuthError>
    /**
     * Refreshes tokens and verifies any returned ID token for this client.
     * Compare its `sub` with the original ID token's `sub` before using it.
     */
    readonly refresh: (
      refreshToken: string | Redacted.Redacted<string>,
      options?: {
        readonly scopes?: ReadonlyArray<string> | undefined
        readonly dpop?: Dpop.Signer | undefined
        readonly parameters?: UrlParams.Input | undefined
      }
    ) => Effect.Effect<OAuth.Tokens & { readonly claims?: IdTokenClaims | undefined }, OAuthError.OAuthError>
    /**
     * Verifies the signature, issuer, audiences, `azp`, expiry, and `iat`.
     * Checks `typ` and `auth_time` when present, and matches `nonce` when
     * requested. With `maxAge`, requires `auth_time` no older than that duration
     * at `requestedAt` (milliseconds, defaulting to now), allowing clock tolerance.
     * With `accessToken`, checks `at_hash` when the token contains it.
     */
    readonly verifyIdToken: (
      idToken: string | Redacted.Redacted<string>,
      options?: {
        readonly nonce?: string | undefined
        readonly maxAge?: Duration.Input | undefined
        readonly requestedAt?: number | undefined
        readonly accessToken?: string | Redacted.Redacted<string> | undefined
      }
    ) => Effect.Effect<IdTokenClaims, OAuthError.OAuthError>
    /**
     * Fetches UserInfo. Pass the ID token's `sub` as `subject` to check that
     * the response is for the same user.
     */
    readonly userInfo: (
      accessToken: string | Redacted.Redacted<string>,
      options?: {
        readonly subject?: string | undefined
        readonly dpop?: Dpop.Signer | undefined
      }
    ) => Effect.Effect<UserInfo, OAuthError.OAuthError>
  }
>()("effect/oauth/Oidc/Client") {}

/**
 * Extends `OAuth.Options` with ID token verification settings.
 *
 * **Details**
 *
 * `algorithms` restricts the asymmetric signing algorithms accepted for ID
 * tokens across `callback`, `refresh`, and `verifyIdToken` (for example, to
 * enforce a client's registered `id_token_signed_response_alg`). Defaults to
 * all supported asymmetric algorithms. `audiences` adds client IDs accepted by
 * `verifyIdToken` in `aud` and `azp`. Tokens from `callback` and `refresh`
 * must still be issued to `clientId`. `clockTolerance` allows 30 seconds by
 * default; `jwks` supplies a key set instead of fetching one from the server's
 * `jwks_uri`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Options<R = never> = OAuth.Options<R> & {
  readonly algorithms?: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
  readonly audiences?: ReadonlyArray<string> | undefined
  readonly clockTolerance?: Duration.Input | undefined
  readonly jwks?: Jwks.Jwks["Service"] | undefined
}

const defaultAlgorithms: ReadonlyArray<Jwk.AsymmetricAlgorithm> = [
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

const hashAlgorithm = (alg: string): Digest.Algorithm =>
  alg.endsWith("384") ? Digest.sha384 : alg.endsWith("512") || alg === "EdDSA" ? Digest.sha512 : Digest.sha256

/**
 * Builds a {@link Client} service. It requires what `OAuth.make` does, plus
 * `Signature` to verify ID tokens and a `Scope` for the remote key set.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = Effect.fnUntraced(function*<R = never>(
  options: Options<R>
): Effect.fn.Return<
  Client["Service"],
  never,
  HttpClient.HttpClient | SecureRandom.SecureRandom | Digest.Digest | Signature.Signature | Scope.Scope | R
> {
  const httpClient = options.transformClient === undefined
    ? yield* HttpClient.HttpClient
    : options.transformClient(yield* HttpClient.HttpClient)
  const noRedirectHttpClient = HttpClient.transformResponse(httpClient, noRedirect)
  const oauth = yield* OAuth.make({ ...options, transformClient: undefined }).pipe(
    Effect.provideService(HttpClient.HttpClient, httpClient)
  )
  const random = yield* SecureRandom.SecureRandom
  const digest = yield* Digest.Digest
  const signature = yield* Signature.Signature
  const scope = yield* Effect.scope
  const idTokenAlgorithms = options.algorithms === undefined ? defaultAlgorithms : [...options.algorithms]
  const audiences = [options.clientId, ...(options.audiences ?? [])]
  const clockTolerance = Duration.toMillis(options.clockTolerance ?? "30 seconds")
  const defaultDpop = options.dpop
  const isIssuer = options.isIssuer
  const userInfoNonces = nonceCache()

  const keySet: Effect.Effect<Jwks.Jwks["Service"], OAuthError.OAuthError> = options.jwks !== undefined
    ? Effect.succeed(options.jwks)
    : yield* cacheSuccess(
      Effect.flatMap(oauth.server, (server) =>
        server.jwks_uri == null
          ? unsupported("discovery", "The authorization server has no jwks_uri")
          : Jwks.makeRemote({ url: server.jwks_uri }).pipe(
            Effect.provideService(HttpClient.HttpClient, noRedirectHttpClient),
            Effect.provideService(Scope.Scope, scope),
            Effect.catch((cause) => unsupported("discovery", "The jwks_uri is not supported", cause))
          ))
    )

  // With `clientId`, the token must be issued to that client rather than to
  // any trusted audience.
  const verify = Effect.fnUntraced(function*(
    idToken: string | Redacted.Redacted<string>,
    verifyOptions: Parameters<Client["Service"]["verifyIdToken"]>[1],
    clientId?: string
  ) {
    const server = yield* oauth.server
    const jwks = yield* keySet
    const { claims, protectedHeader } = yield* Jwt.verifyWithKeySet(IdTokenClaimsSchema, idToken, {
      algorithms: idTokenAlgorithms,
      audience: audiences,
      clockTolerance
    }).pipe(
      Effect.provideService(Jwks.Jwks, jwks),
      Effect.provideService(Signature.Signature, signature),
      Effect.catch((cause) =>
        cause._tag === "JoseError" && cause.reason._tag === "KeySetUnavailable"
          ? requestFailed("discovery", cause.reason.description, undefined, cause)
          : verificationFailed("The ID token is invalid", cause)
      )
    )
    if (!matchesIssuer(isIssuer, server.issuer, claims.iss)) {
      return yield* verificationFailed("The ID token issuer is not accepted")
    }
    if (protectedHeader.typ !== undefined && !/^(application\/)?jwt$/i.test(protectedHeader.typ)) {
      return yield* verificationFailed("The token is not an ID token")
    }
    const aud = typeof claims.aud === "string" ? [claims.aud] : claims.aud
    if (aud.some((audience) => !audiences.includes(audience))) {
      return yield* verificationFailed("The ID token has an untrusted audience")
    }
    if (
      (clientId !== undefined && !aud.includes(clientId)) ||
      (claims.azp === undefined
        ? aud.length > 1
        : !(clientId === undefined ? audiences : [clientId]).includes(claims.azp))
    ) {
      return yield* verificationFailed("The ID token was issued to another client")
    }
    // `Jwt.verifyWithKeySet` checks `iat` only with `maxTokenAge`.
    const now = yield* Clock.currentTimeMillis
    if (claims.iat * 1000 > now + clockTolerance || (claims.auth_time ?? 0) * 1000 > now + clockTolerance) {
      return yield* verificationFailed("The ID token is issued in the future")
    }
    if (verifyOptions?.nonce !== undefined && claims.nonce !== verifyOptions.nonce) {
      return yield* verificationFailed("The ID token nonce does not match")
    }
    if (verifyOptions?.maxAge !== undefined) {
      const requestedAt = verifyOptions.requestedAt ?? now
      if (
        claims.auth_time === undefined ||
        claims.auth_time * 1000 < requestedAt - Duration.toMillis(verifyOptions.maxAge) - clockTolerance
      ) {
        return yield* verificationFailed("The authentication is older than max_age")
      }
    }
    if (verifyOptions?.accessToken !== undefined && claims.at_hash !== undefined) {
      const hash = yield* digest.digest(
        hashAlgorithm(protectedHeader.alg),
        utf8(unwrap(verifyOptions.accessToken))
      )
      if (Base64Url.encode(hash.subarray(0, hash.length / 2)) !== claims.at_hash) {
        return yield* verificationFailed("The ID token at_hash does not match the access token")
      }
    }
    return claims
  })
  const verifyIdToken: Client["Service"]["verifyIdToken"] = (idToken, verifyOptions) => verify(idToken, verifyOptions)

  return Client.of({
    ...oauth,
    authorize: Effect.fnUntraced(function*(authorizeOptions) {
      const parameters = UrlParams.fromInput(authorizeOptions.parameters ?? []).params
      const reserved = reservedParameter(parameters, ["nonce", "max_age"])
      if (reserved !== undefined) {
        return yield* requestFailed("authorization", `The ${reserved} parameter is reserved`)
      }
      const nonce = Base64Url.encode(yield* random.randomBytes(32))
      const maxAge = authorizeOptions.maxAge === undefined
        ? undefined
        : Math.floor(Duration.toSeconds(authorizeOptions.maxAge))
      const { transaction, url } = yield* oauth.authorize({
        redirectUri: authorizeOptions.redirectUri,
        scopes: ["openid", ...(authorizeOptions.scopes ?? []).filter((scope) => scope !== "openid")],
        dpop: authorizeOptions.dpop,
        parameters: [
          ["nonce", nonce],
          ...(maxAge === undefined ? [] : [["max_age", String(maxAge)] as const]),
          ...parameters
        ]
      })
      return { url, transaction: maxAge === undefined ? { ...transaction, nonce } : { ...transaction, nonce, maxAge } }
    }),
    verifyCallback: Effect.fnUntraced(function*(transaction, params, callbackOptions) {
      if (transaction.nonce === undefined || transaction.nonce.length === 0) {
        return yield* fail(new OAuthError.CallbackRejected({ reason: "transactionMismatch" }))
      }
      return yield* oauth.verifyCallback(transaction, params, callbackOptions)
    }),
    callback: Effect.fnUntraced(function*(transaction, params, callbackOptions) {
      if (transaction.nonce === undefined || transaction.nonce.length === 0) {
        return yield* fail(new OAuthError.CallbackRejected({ reason: "transactionMismatch" }))
      }
      const tokens = yield* oauth.callback(transaction, params, callbackOptions)
      if (tokens.idToken === undefined) return yield* verificationFailed("The token response has no ID token")
      const claims = yield* verify(tokens.idToken, {
        nonce: transaction.nonce,
        maxAge: transaction.maxAge === undefined ? undefined : Duration.seconds(transaction.maxAge),
        requestedAt: transaction.requestedAt,
        accessToken: tokens.accessToken
      }, transaction.clientId)
      return { ...tokens, claims }
    }),
    refresh: (refreshToken, refreshOptions) =>
      Effect.flatMap(oauth.refresh(refreshToken, refreshOptions), (tokens) =>
        tokens.idToken === undefined
          ? Effect.succeed(tokens)
          : Effect.map(verify(tokens.idToken, { accessToken: tokens.accessToken }, options.clientId), (claims) => ({
            ...tokens,
            claims
          }))),
    verifyIdToken,
    userInfo: Effect.fnUntraced(function*(accessToken, userInfoOptions) {
      const server = yield* oauth.server
      if (server.userinfo_endpoint == null) {
        return yield* unsupported("userinfo", "The authorization server has no UserInfo endpoint")
      }
      const signer = userInfoOptions?.dpop ?? defaultDpop
      const baseRequest = HttpClientRequest.get(server.userinfo_endpoint, { acceptJson: true })
      const send = Effect.fnUntraced(function*(nonce: string | undefined) {
        const request = signer === undefined
          ? HttpClientRequest.bearerToken(baseRequest, accessToken)
          : yield* signer.authorize(baseRequest, accessToken, { nonce })
        const response = yield* noRedirectHttpClient.execute(request).pipe(Effect.mapError(httpFailure("userinfo")))
        const nextNonce = signer === undefined ? undefined : dpopNonce(response.headers)
        if (signer !== undefined && nextNonce !== undefined) {
          userInfoNonces.set(signer.thumbprint, nextNonce)
        }
        return { response, nextNonce }
      })
      const sentNonce = signer === undefined ? undefined : userInfoNonces.get(signer.thumbprint)
      let { nextNonce, response } = yield* send(sentNonce)
      if (
        signer !== undefined &&
        response.status === 401 &&
        hasDpopNonceChallenge(response.headers["www-authenticate"]) &&
        nextNonce !== undefined &&
        nextNonce !== sentNonce
      ) {
        ;({ response } = yield* send(nextNonce))
      }
      if (response.status !== 200) {
        return yield* requestFailed("userinfo", "The UserInfo request was not successful", response.status)
      }
      const body = yield* readJson(response)
      if (!isRecord(body) || typeof body.sub !== "string") {
        return yield* requestFailed("userinfo", "The UserInfo response is invalid", response.status)
      }
      if (userInfoOptions?.subject !== undefined && body.sub !== userInfoOptions.subject) {
        return yield* verificationFailed("The UserInfo subject does not match")
      }
      return body as UserInfo
    })
  })
})

/**
 * Layer that provides the {@link Client} service built by {@link make}, as
 * both `Oidc.Client` and `OAuth.Client`.
 *
 * **Gotchas**
 *
 * For several providers, build clients with {@link make} or use a
 * `LayerMap`: two layers that provide `OAuth.Client` replace one another.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = <R = never>(
  options: Options<R>
): Layer.Layer<
  Client | OAuth.Client,
  never,
  HttpClient.HttpClient | SecureRandom.SecureRandom | Digest.Digest | Signature.Signature | R
> =>
  Layer.effectContext(
    Effect.map(make(options), (client) => Context.make(Client, client).pipe(Context.add(OAuth.Client, client)))
  )

/**
 * Layer that provides the {@link Client} service from configuration, as both
 * `Oidc.Client` and `OAuth.Client`. The client authenticates with
 * `client_secret_basic` when `clientSecret` is given, and as a public client
 * otherwise.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerConfig = (options: OAuth.ConfigOptions): Layer.Layer<
  Client | OAuth.Client,
  Config.ConfigError,
  HttpClient.HttpClient | SecureRandom.SecureRandom | Digest.Digest | Signature.Signature
> => Layer.unwrap(Effect.map(fromConfig(options), layer))
