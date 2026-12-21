/**
 * An OAuth 2.1 client for one authorization server: authorization requests
 * with PKCE, callbacks, token requests, and revocation.
 *
 * {@link make} and {@link layer} build the {@link Client} service. With an
 * `issuer`, the server metadata is discovered on first use and cached; with a
 * `server`, it is used as given. Requests go through the `HttpClient`
 * service, so timeouts, retries, and proxies are configured there or with
 * `transformClient`.
 *
 * Token, refresh, and revocation requests never follow redirects, so they
 * need an `HttpClient` that can turn redirects off. This includes public
 * clients, since the code exchange sends the PKCE verifier. Fetch, undici,
 * and `node:http` can. `XMLHttpRequest`, `NativeHttpClient`, and React
 * Native's built-in fetch cannot, and fail before sending. On React Native,
 * use `FetchHttpClient.layer` and provide `expo/fetch` as
 * `FetchHttpClient.Fetch`; the global fetch is not trusted there.
 *
 * **Example** (Signing in with an authorization code)
 *
 * ```ts
 * import { ClientAuth, OAuth } from "effect/oauth"
 *
 * const GitHub = OAuth.layer({
 *   server: {
 *     issuer: "https://github.com",
 *     authorization_endpoint: "https://github.com/login/oauth/authorize",
 *     token_endpoint: "https://github.com/login/oauth/access_token"
 *   },
 *   clientId: "client-id",
 *   clientAuth: ClientAuth.secretPost("client-secret")
 * })
 *
 * // Redirect the browser to `url` and store `transaction` until the callback.
 * const start = OAuth.Client.use((client) => client.authorize({ redirectUri: "https://app.example/callback" }))
 *
 * const finish = (callbackUrl: string, transaction: OAuth.Transaction) =>
 *   OAuth.Client.use((client) => client.callback(transaction, callbackUrl))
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
import * as Effect from "../Effect.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as HttpClient from "../http/HttpClient.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import { unwrap } from "../http/internal/urlParams.ts"
import * as UrlParams from "../http/UrlParams.ts"
import * as Layer from "../Layer.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as Tracer from "../Tracer.ts"
import * as ClientAuth from "./ClientAuth.ts"
import type * as Dpop from "./Dpop.ts"
import { fromConfig } from "./internal/config.ts"
import {
  cacheSuccess,
  dpopNonce,
  fail,
  httpFailure,
  isRecord,
  matchesIssuer,
  nonceCache,
  noRedirect,
  optionalString,
  parseEndpoint,
  readJson,
  requestFailed,
  reservedParameter,
  unsupported,
  utf8
} from "./internal/utils.ts"
import * as OAuthError from "./OAuthError.ts"

/**
 * Authorization server metadata (RFC 8414 and OpenID Connect Discovery). Only
 * the members this package reads are typed; the others are kept.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface AuthorizationServer {
  readonly issuer: string
  readonly authorization_endpoint?: string | undefined
  readonly token_endpoint: string
  readonly revocation_endpoint?: string | undefined
  readonly userinfo_endpoint?: string | undefined
  readonly jwks_uri?: string | undefined
  readonly authorization_response_iss_parameter_supported?: boolean | undefined
  readonly require_pushed_authorization_requests?: boolean | undefined
  readonly dpop_signing_alg_values_supported?: ReadonlyArray<string> | undefined
  readonly [key: string]: unknown
}

/**
 * Schema for the state an application stores between redirecting to the
 * authorization server and handling the callback.
 *
 * **Details**
 *
 * `issuer` and `clientId` identify the client that created the transaction;
 * `callback` rejects a transaction from another client. `dpopJkt` binds the
 * code to a `Dpop.Signer` when DPoP is used. `requestedAt` is the time of the
 * request in milliseconds. `nonce` and `maxAge` (in seconds) are set by OpenID
 * Connect clients.
 *
 * **Gotchas**
 *
 * The transaction contains the PKCE verifier. Store it where only the
 * application can read it, such as an encrypted cookie (`Jwt.encrypt`) or
 * server-side session.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const Transaction = Schema.Struct({
  issuer: Schema.String,
  clientId: Schema.String,
  state: Schema.String,
  codeVerifier: Schema.String,
  redirectUri: Schema.String,
  requestedAt: Schema.Finite,
  dpopJkt: Schema.optionalKey(Schema.String),
  nonce: Schema.optionalKey(Schema.String),
  maxAge: Schema.optionalKey(Schema.Finite)
})

/**
 * The state stored between the authorization request and the callback.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Transaction = typeof Transaction.Type

/**
 * A successful token response.
 *
 * **Details**
 *
 * `expiresAt` is in milliseconds, computed from `expires_in` when the
 * response arrives. `extra` holds every other member of the response, such as
 * provider-specific fields.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Tokens {
  readonly accessToken: Redacted.Redacted<string>
  readonly tokenType: string
  readonly expiresAt?: number | undefined
  readonly refreshToken?: Redacted.Redacted<string> | undefined
  readonly idToken?: Redacted.Redacted<string> | undefined
  readonly scope?: string | undefined
  readonly dpopNonce?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Callback parameters: a callback URL (absolute or `/`-prefixed path), or
 * parsed query or `form_post` parameters.
 *
 * **Details**
 *
 * Strings are parsed as callback URLs. Pass a raw `form_post` body as
 * `new URLSearchParams(body)`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type CallbackInput = URL | string | UrlParams.Input

/**
 * Service for one authorization server and client registration.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class Client extends Context.Service<Client, {
  /**
   * The supplied server metadata, or metadata discovered and cached on first use.
   */
  readonly server: Effect.Effect<AuthorizationServer, OAuthError.OAuthError>
  /**
   * Builds an authorization URL with a fresh `state` and PKCE `S256`
   * challenge. `parameters` are added to the URL, for example `prompt` or
   * `resource`; parameters the client sets, `code_verifier`, and client
   * credentials are rejected. Fails when the server requires pushed
   * authorization requests.
   */
  readonly authorize: (options: {
    readonly redirectUri: string
    readonly scopes?: ReadonlyArray<string> | undefined
    readonly dpop?: Dpop.Signer | undefined
    readonly parameters?: UrlParams.Input | undefined
  }) => Effect.Effect<{ readonly url: URL; readonly transaction: Transaction }, OAuthError.OAuthError>
  /**
   * Checks the callback against the transaction and the server and returns the
   * authorization code without sending a token request. Use this when redeeming
   * the code yourself, for example with a provider whose token response is not
   * standard OAuth.
   */
  readonly verifyCallback: (
    transaction: Transaction,
    params: CallbackInput,
    options?: { readonly dpop?: Dpop.Signer | undefined }
  ) => Effect.Effect<{ readonly code: string }, OAuthError.OAuthError>
  /**
   * Checks the callback against the transaction and the server, then redeems
   * the code. A rejected callback sends no token request.
   */
  readonly callback: (
    transaction: Transaction,
    params: CallbackInput,
    options?: { readonly dpop?: Dpop.Signer | undefined }
  ) => Effect.Effect<Tokens, OAuthError.OAuthError>
  /**
   * Redeems an authorization code obtained without a transaction from this
   * client, for example by a mobile app. Like every token request, it needs
   * an `HttpClient` that can turn redirects off.
   */
  readonly exchangeCode: (options: {
    readonly code: string
    readonly codeVerifier: string
    readonly redirectUri: string
    readonly dpop?: Dpop.Signer | undefined
    readonly parameters?: UrlParams.Input | undefined
  }) => Effect.Effect<Tokens, OAuthError.OAuthError>
  /**
   * Refreshes tokens. The result keeps the given refresh token when the
   * server does not issue a new one.
   */
  readonly refresh: (
    refreshToken: string | Redacted.Redacted<string>,
    options?: {
      readonly scopes?: ReadonlyArray<string> | undefined
      readonly dpop?: Dpop.Signer | undefined
      readonly parameters?: UrlParams.Input | undefined
    }
  ) => Effect.Effect<Tokens, OAuthError.OAuthError>
  readonly clientCredentials: (options?: {
    readonly scopes?: ReadonlyArray<string> | undefined
    readonly dpop?: Dpop.Signer | undefined
    readonly parameters?: UrlParams.Input | undefined
  }) => Effect.Effect<Tokens, OAuthError.OAuthError>
  /**
   * Sends an authenticated token request with the given parameters,
   * including `grant_type`, for extension grants.
   */
  readonly tokenRequest: (
    parameters: UrlParams.Input,
    options?: { readonly dpop?: Dpop.Signer | undefined }
  ) => Effect.Effect<Tokens, OAuthError.OAuthError>
  /**
   * Revokes a token (RFC 7009).
   */
  readonly revoke: (
    token: string | Redacted.Redacted<string>,
    options?: { readonly tokenTypeHint?: string | undefined }
  ) => Effect.Effect<void, OAuthError.OAuthError>
}>()("effect/oauth/OAuth/Client") {}

/**
 * Options for {@link make} and {@link layer}: the client registration, and
 * either the `issuer` to discover or the `server` metadata.
 *
 * **Details**
 *
 * `clientAuth` defaults to `ClientAuth.none`. `dpop` attaches RFC 9449 proofs
 * to authorization and token requests unless overridden per call. `isIssuer`
 * replaces the exact issuer comparison applied to the discovery document, the
 * callback `iss` parameter, and ID tokens, for multi-tenant providers whose
 * issuer varies.
 *
 * The issuer, authorization, token, revocation, and UserInfo URLs must use
 * HTTPS, or HTTP on a loopback host for local development. OIDC remote key
 * sets require HTTPS.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Options<R = never> =
  & {
    readonly clientId: string
    readonly clientAuth?: ClientAuth.ClientAuth<R> | undefined
    readonly dpop?: Dpop.Signer | undefined
    readonly isIssuer?: ((issuer: string) => boolean) | undefined
    readonly transformClient?: ((client: HttpClient.HttpClient) => HttpClient.HttpClient) | undefined
  }
  & (
    | { readonly issuer: string; readonly server?: undefined }
    | { readonly server: AuthorizationServer; readonly issuer?: undefined }
  )

const scope = (scopes: ReadonlyArray<string> | undefined) =>
  scopes === undefined || scopes.length === 0 ? [] : [["scope", scopes.join(" ")] as const]

const errorResponse = (
  endpoint: "token" | "revocation",
  body: unknown,
  status: number,
  dpopNonce?: string
): Effect.Effect<never, OAuthError.OAuthError> =>
  isRecord(body) && typeof body.error === "string"
    ? fail(
      new OAuthError.ErrorResponse({
        endpoint,
        code: body.error,
        description: typeof body.error_description === "string" ? body.error_description : undefined,
        status,
        ...(dpopNonce === undefined ? {} : { dpopNonce })
      })
    )
    : requestFailed(endpoint, "The response is not a valid token or error response", status)

/**
 * Fetches and validates authorization server metadata from the OpenID
 * Connect well-known URL. Tries the RFC 8414 URL if the first returns a
 * status other than 200.
 *
 * **Details**
 *
 * The document's `issuer` must equal `issuer`, or pass `isIssuer` when it
 * is given. Use it to fetch, adjust, or cache metadata yourself and pass it to
 * {@link make} as `server`.
 *
 * @stability unstable
 * @category discovery
 * @since 4.3.0
 */
export const discover = (
  issuer: string,
  options?: { readonly isIssuer?: ((issuer: string) => boolean) | undefined }
): Effect.Effect<AuthorizationServer, OAuthError.OAuthError, HttpClient.HttpClient> =>
  HttpClient.HttpClient.use((client) => discoverWith(client, issuer, options?.isIssuer))

const discoverWith = Effect.fnUntraced(function*(
  client: HttpClient.HttpClient,
  issuer: string,
  isIssuer: ((issuer: string) => boolean) | undefined
): Effect.fn.Return<AuthorizationServer, OAuthError.OAuthError> {
  const url = parseEndpoint(issuer)
  if (url === undefined) return yield* requestFailed("discovery", "The issuer is not an HTTPS URL")
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "")
  let status = 0
  for (
    const location of [
      `${url.origin}${path}/.well-known/openid-configuration`,
      `${url.origin}/.well-known/oauth-authorization-server${path}`
    ]
  ) {
    const response = yield* client.get(location, { acceptJson: true }).pipe(Effect.mapError(httpFailure("discovery")))
    status = response.status
    if (status !== 200) continue
    const body = yield* readJson(response)
    if (!isRecord(body) || !optionalString(body.jwks_uri ?? undefined)) {
      return yield* requestFailed("discovery", "The discovery document is invalid", status)
    }
    const invalid = invalidEndpoint(body)
    if (invalid !== undefined) return yield* requestFailed("discovery", invalid, status)
    if (!matchesIssuer(isIssuer, issuer, body.issuer as string)) {
      return yield* requestFailed("discovery", "The discovery document is for another issuer", status)
    }
    const normalized: Record<string, unknown> = { ...body }
    for (const key of nullableEndpoints) {
      if (normalized[key] === null) delete normalized[key]
    }
    return normalized as AuthorizationServer
  }
  return yield* requestFailed("discovery", "The discovery document was not found", status)
})

const requiredEndpoints = ["issuer", "token_endpoint"]
const optionalEndpoints = ["authorization_endpoint", "revocation_endpoint", "userinfo_endpoint"]
const nullableEndpoints = [...optionalEndpoints, "jwks_uri"]

const invalidEndpoint = (server: Readonly<Record<string, unknown>>): string | undefined => {
  const key = [...requiredEndpoints, ...optionalEndpoints.filter((key) => server[key] != null)]
    .find((key) => parseEndpoint(server[key]) === undefined)
  return key === undefined ? undefined : `The ${key} is not an HTTPS URL`
}

const supportsDpopAlgorithm = (metadata: AuthorizationServer, signer: Dpop.Signer): boolean =>
  !Array.isArray(metadata.dpop_signing_alg_values_supported) ||
  metadata.dpop_signing_alg_values_supported.includes(signer.algorithm)

// Extension parameters must not override generated values or expose secrets.
const reservedParameters = [
  "response_type",
  "client_id",
  "client_secret",
  "client_assertion",
  "client_assertion_type",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "code_verifier",
  "dpop_jkt"
]

const randomString = (random: SecureRandom.SecureRandom["Service"]) =>
  Effect.map(random.randomBytes(32), Base64Url.encode)

const callbackParams = (input: CallbackInput): ReadonlyArray<readonly [string, string]> | undefined => {
  if (typeof input === "string") {
    try {
      input = input.startsWith("/") && !input.startsWith("//")
        ? new URL(input, "http://localhost")
        : new URL(input)
    } catch {
      return undefined
    }
  }
  if (input instanceof URL) return [...input.searchParams]
  return UrlParams.fromInput(input).params.map(([key, value]) => [key, unwrap(value)] as const)
}

/**
 * Builds a {@link Client} service from the `HttpClient`, `SecureRandom`, and
 * `Digest` services, and the services `clientAuth` requires.
 *
 * **Details**
 *
 * Discovery runs on first use. A failed discovery is retried by the next
 * call; a successful one is kept.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = Effect.fnUntraced(function*<R = never>(
  options: Options<R>
): Effect.fn.Return<Client["Service"], never, HttpClient.HttpClient | SecureRandom.SecureRandom | Digest.Digest | R> {
  const httpClient = options.transformClient === undefined
    ? yield* HttpClient.HttpClient
    : options.transformClient(yield* HttpClient.HttpClient)
  const random = yield* SecureRandom.SecureRandom
  const digest = yield* Digest.Digest
  const authContext = Context.omit(Tracer.ParentSpan)(yield* Effect.context<R>()) as Context.Context<R>
  const clientAuth: ClientAuth.ClientAuth<R> = options.clientAuth ?? ClientAuth.none
  const defaultDpop = options.dpop
  const clientId = options.clientId
  const isIssuer = options.isIssuer
  const tokenNonces = nonceCache()

  const invalid = options.server === undefined ? undefined : invalidEndpoint(options.server)
  const server: Effect.Effect<AuthorizationServer, OAuthError.OAuthError> = options.server !== undefined
    ? invalid === undefined ? Effect.succeed(options.server) : requestFailed("discovery", invalid)
    : yield* cacheSuccess(discoverWith(httpClient, options.issuer, isIssuer))

  const post = Effect.fnUntraced(function*(
    endpoint: "token" | "revocation",
    parameters: UrlParams.Input,
    dpopSigner?: Dpop.Signer,
    nonce?: string
  ) {
    const metadata = yield* server
    const url = endpoint === "token" ? metadata.token_endpoint : metadata.revocation_endpoint
    if (url == null) {
      return yield* unsupported(endpoint, `The authorization server has no ${endpoint} endpoint`)
    }
    if (dpopSigner !== undefined && !supportsDpopAlgorithm(metadata, dpopSigner)) {
      return yield* unsupported(
        endpoint,
        `The authorization server does not support DPoP algorithm ${dpopSigner.algorithm}`
      )
    }
    const credentials = yield* clientAuth({ clientId, issuer: metadata.issuer, endpoint: url }).pipe(
      // The caller's clock applies even when it is the default, which has no
      // entry to override the captured one.
      Effect.updateContext((context: Context.Context<never>) =>
        Context.add(Context.merge(authContext, context), Clock.Clock, Context.get(context, Clock.Clock))
      )
    )
    let headers: Record<string, string> = { ...credentials.headers }
    if (dpopSigner !== undefined) {
      const proof = yield* dpopSigner.proof({ method: "POST", url, nonce })
      headers = { ...headers, dpop: Redacted.value(proof) }
      Redacted.wipeUnsafe(proof)
    }
    const request = HttpClientRequest.post(url, {
      acceptJson: true,
      headers
    }).pipe(
      HttpClientRequest.bodyUrlParams([
        ...UrlParams.fromInput(parameters).params,
        ...Object.entries(credentials.params ?? {})
      ])
    )
    const response = yield* noRedirect(httpClient.execute(request)).pipe(Effect.mapError(httpFailure(endpoint)))
    const nextNonce = dpopSigner === undefined ? undefined : dpopNonce(response.headers)
    if (dpopSigner !== undefined && nextNonce !== undefined) {
      tokenNonces.set(dpopSigner.thumbprint, nextNonce)
    }
    return { status: response.status, body: yield* readJson(response), dpopNonce: nextNonce }
  })

  const tokenRequest: Client["Service"]["tokenRequest"] = Effect.fnUntraced(function*(parameters, requestOptions) {
    const signer = requestOptions?.dpop ?? defaultDpop
    const sentNonce = signer === undefined ? undefined : tokenNonces.get(signer.thumbprint)
    let result = yield* post("token", parameters, signer, sentNonce)
    if (
      signer !== undefined &&
      result.status === 400 &&
      isRecord(result.body) &&
      result.body.error === "use_dpop_nonce" &&
      result.dpopNonce !== undefined &&
      result.dpopNonce !== sentNonce
    ) {
      result = yield* post("token", parameters, signer, result.dpopNonce)
    }
    const { body, dpopNonce: responseNonce, status } = result
    // Some servers send an error with status 200.
    if (status < 200 || status >= 300 || !isRecord(body) || body.error != null) {
      return yield* errorResponse("token", body, status, responseNonce)
    }
    const { access_token, token_type, expires_in, refresh_token, id_token, scope, ...extra } = body
    const rawExpiresIn = expires_in ?? undefined
    const expiresIn = typeof rawExpiresIn === "string"
      ? rawExpiresIn.trim() === "" ? Number.NaN : Number(rawExpiresIn)
      : rawExpiresIn
    const refreshToken = refresh_token ?? undefined
    const idToken = id_token ?? undefined
    const tokenScope = scope ?? undefined
    if (
      typeof access_token !== "string" || typeof token_type !== "string" || !optionalString(refreshToken) ||
      !optionalString(idToken) || !optionalString(tokenScope) ||
      (expiresIn !== undefined && (typeof expiresIn !== "number" || !Number.isFinite(expiresIn)))
    ) {
      return yield* requestFailed("token", "The token response is invalid", status)
    }
    if (signer !== undefined && token_type.toLowerCase() !== "dpop") {
      return yield* requestFailed("token", `Expected a DPoP token_type, got ${token_type}`, status)
    }
    return {
      accessToken: Redacted.make(access_token),
      tokenType: token_type,
      expiresAt: expiresIn === undefined ? undefined : (yield* Clock.currentTimeMillis) + expiresIn * 1000,
      refreshToken: refreshToken === undefined ? undefined : Redacted.make(refreshToken),
      idToken: idToken === undefined ? undefined : Redacted.make(idToken),
      scope: tokenScope,
      ...(responseNonce === undefined ? {} : { dpopNonce: responseNonce }),
      extra
    } satisfies Tokens
  })

  const exchangeCode: Client["Service"]["exchangeCode"] = (options) =>
    tokenRequest(
      [
        ["grant_type", "authorization_code"],
        ["code", options.code],
        ["redirect_uri", options.redirectUri],
        ["code_verifier", options.codeVerifier],
        ...UrlParams.fromInput(options.parameters ?? []).params
      ],
      { dpop: options.dpop }
    )

  const verifyCallback: Client["Service"]["verifyCallback"] = Effect.fnUntraced(
    function*(transaction, input, callbackOptions) {
      const params = callbackParams(input)
      if (params === undefined) return yield* fail(new OAuthError.CallbackRejected({ reason: "invalidUrl" }))
      const values = new Map<string, string>()
      for (const [key, value] of params) {
        if (values.has(key)) return yield* fail(new OAuthError.CallbackRejected({ reason: "duplicateParameter" }))
        values.set(key, value)
      }
      if (values.get("state") !== transaction.state) {
        return yield* fail(new OAuthError.CallbackRejected({ reason: "stateMismatch" }))
      }
      const metadata = yield* server
      const signer = callbackOptions?.dpop ?? defaultDpop
      // Bind the transaction to this registration and DPoP key before returning or sending its code.
      if (
        transaction.issuer !== metadata.issuer ||
        transaction.clientId !== clientId ||
        (transaction.dpopJkt !== undefined && transaction.dpopJkt !== signer?.thumbprint)
      ) {
        return yield* fail(new OAuthError.CallbackRejected({ reason: "transactionMismatch" }))
      }
      const iss = values.get("iss")
      if (iss === undefined) {
        if (metadata.authorization_response_iss_parameter_supported === true) {
          return yield* fail(new OAuthError.CallbackRejected({ reason: "missingIssuer" }))
        }
      } else if (!matchesIssuer(isIssuer, metadata.issuer, iss)) {
        return yield* fail(new OAuthError.CallbackRejected({ reason: "issuerMismatch" }))
      }
      const error = values.get("error")
      if (error !== undefined) {
        return yield* fail(
          new OAuthError.ErrorResponse({
            endpoint: "authorization",
            code: error,
            description: values.get("error_description")
          })
        )
      }
      const code = values.get("code")
      if (code === undefined) return yield* fail(new OAuthError.CallbackRejected({ reason: "missingCode" }))
      return { code }
    }
  )

  return Client.of({
    server,
    authorize: Effect.fnUntraced(function*(authorizeOptions) {
      const metadata = yield* server
      if (metadata.authorization_endpoint == null) {
        return yield* unsupported("authorization", "The authorization server has no authorization endpoint")
      }
      if (metadata.require_pushed_authorization_requests === true) {
        return yield* unsupported("authorization", "The authorization server requires pushed authorization requests")
      }
      const signer = authorizeOptions.dpop ?? defaultDpop
      if (signer !== undefined && !supportsDpopAlgorithm(metadata, signer)) {
        return yield* unsupported(
          "authorization",
          `The authorization server does not support DPoP algorithm ${signer.algorithm}`
        )
      }
      const parameters = UrlParams.fromInput(authorizeOptions.parameters ?? []).params
      const reserved = reservedParameter(parameters, reservedParameters)
      if (reserved !== undefined) {
        return yield* requestFailed("authorization", `The ${reserved} parameter is reserved`)
      }
      const state = yield* randomString(random)
      const codeVerifier = yield* randomString(random)
      const challenge = yield* digest.digest(Digest.sha256, utf8(codeVerifier))
      const url = new URL(metadata.authorization_endpoint)
      for (
        const [key, value] of [
          ["response_type", "code"],
          ["client_id", clientId],
          ["redirect_uri", authorizeOptions.redirectUri],
          ...scope(authorizeOptions.scopes),
          ["state", state],
          ["code_challenge", Base64Url.encode(challenge)],
          ["code_challenge_method", "S256"],
          ...(signer === undefined ? [] : [["dpop_jkt", signer.thumbprint] as const]),
          ...parameters
        ] as const
      ) {
        url.searchParams.append(key, unwrap(value))
      }
      return {
        url,
        transaction: {
          issuer: metadata.issuer,
          clientId,
          state,
          codeVerifier,
          redirectUri: authorizeOptions.redirectUri,
          requestedAt: yield* Clock.currentTimeMillis,
          ...(signer === undefined ? {} : { dpopJkt: signer.thumbprint })
        }
      }
    }),
    verifyCallback,
    callback: Effect.fnUntraced(function*(transaction, input, callbackOptions) {
      const { code } = yield* verifyCallback(transaction, input, callbackOptions)
      return yield* exchangeCode({
        code,
        codeVerifier: transaction.codeVerifier,
        redirectUri: transaction.redirectUri,
        dpop: callbackOptions?.dpop ?? defaultDpop
      })
    }),
    exchangeCode,
    refresh: (refreshToken, refreshOptions) =>
      Effect.map(
        tokenRequest(
          [
            ["grant_type", "refresh_token"],
            ["refresh_token", refreshToken],
            ...scope(refreshOptions?.scopes),
            ...UrlParams.fromInput(refreshOptions?.parameters ?? []).params
          ],
          { dpop: refreshOptions?.dpop }
        ),
        (tokens) =>
          tokens.refreshToken === undefined
            ? {
              ...tokens,
              refreshToken: Redacted.isRedacted(refreshToken) ? refreshToken : Redacted.make(refreshToken)
            }
            : tokens
      ),
    clientCredentials: (credentialsOptions) =>
      tokenRequest(
        [
          ["grant_type", "client_credentials"],
          ...scope(credentialsOptions?.scopes),
          ...UrlParams.fromInput(credentialsOptions?.parameters ?? []).params
        ],
        { dpop: credentialsOptions?.dpop }
      ),
    tokenRequest,
    revoke: Effect.fnUntraced(function*(token, revokeOptions) {
      const { body, status } = yield* post("revocation", [
        ["token", token],
        ["token_type_hint", revokeOptions?.tokenTypeHint]
      ])
      if (status < 200 || status >= 300) return yield* errorResponse("revocation", body, status)
    })
  })
})

/**
 * Layer that provides the {@link Client} service built by {@link make}.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = <R = never>(
  options: Options<R>
): Layer.Layer<Client, never, HttpClient.HttpClient | SecureRandom.SecureRandom | Digest.Digest | R> =>
  Layer.effect(Client, make(options))

/**
 * Configuration read by {@link layerConfig} and `Oidc.layerConfig`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ConfigOptions {
  readonly issuer: Config.Config<string>
  readonly clientId: Config.Config<string>
  readonly clientSecret?: Config.Config<Redacted.Redacted<string>> | undefined
  readonly transformClient?: ((client: HttpClient.HttpClient) => HttpClient.HttpClient) | undefined
}

/**
 * Layer that provides the {@link Client} service from configuration. The
 * client authenticates with `client_secret_basic` when `clientSecret` is
 * given, and as a public client otherwise.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerConfig = (
  options: ConfigOptions
): Layer.Layer<Client, Config.ConfigError, HttpClient.HttpClient | SecureRandom.SecureRandom | Digest.Digest> =>
  Layer.unwrap(Effect.map(fromConfig(options), layer))
