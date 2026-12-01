/**
 * OAuth 2.1 relying-party protocol operations, authorization transactions,
 * callback decoding and validation, and the `Discovery`-bound {@link Client}
 * service.
 *
 * Stateless functions ({@link authorizationUrl}, {@link prepareAuthorization},
 * {@link exchangeRaw}, {@link exchange}, {@link revoke}) accept explicit
 * endpoint URLs and credentials with no `Discovery` or `Scope` requirements,
 * supporting pure OAuth 2.0 providers without an issuer and dynamic
 * multi-tenant configurations. {@link make} and {@link layer} compose those
 * operations with {@link Discovery.Discovery} and captured `HttpClient`
 * settings into the {@link Client} service.
 *
 * **Gotchas**
 *
 * `exchange` and `exchangeRaw` are interruptible, single-attempt, and scoped
 * through the bounded response read. Never automatically retry an ambiguous
 * token exchange or revocation. HTTP callback handlers can wrap token exchange
 * and session persistence in `Effect.uninterruptible` (still bounded by the
 * client's `timeout`) so a browser disconnect mid-callback does not lose
 * tokens from a spent single-use code. `response_mode` is omitted on
 * authorization URLs for `"query"` (the default for `response_type=code`) and
 * emitted only for `"form_post"`.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import type * as Digest from "../crypto/Digest.ts"
import * as Mac from "../crypto/Mac.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as DateTime from "../DateTime.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import * as HttpClient from "../http/HttpClient.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as Tracer from "../Tracer.ts"
import * as ClientAuth from "./ClientAuth.ts"
import * as Discovery from "./Discovery.ts"
import * as Grant from "./Grant.ts"
import * as InternalGrant from "./internal/grant.ts"
import * as Transport from "./internal/transport.ts"
import * as V from "./internal/validation.ts"
import * as OAuthError from "./OAuthError.ts"
import * as Pkce from "./Pkce.ts"

/**
 * Authorization callback delivery mode.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type ResponseMode = "query" | "form_post"

/**
 * RFC 9207 authorization-response `iss` parameter policy.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type IssuerIdentificationMode = "required" | "optional" | "unsupported"

/**
 * Schema for a serializable authorization ceremony transaction.
 *
 * **Details**
 *
 * Uses `Schema.RedactedFromValue`, `DateTimeUtcFromMillis`, and
 * `DurationFromMillis` so transactions can be sealed directly with `Jwt.encrypt`.
 * Pass a dedicated `typ` header (for example `{ typ: "oauth-transaction+jwt" }`)
 * when sealing into cookies so transaction JWEs cannot be confused with other
 * encrypted tokens sharing a key. `issuer` is optional for pure OAuth 2.0 flows
 * where `issuerIdentification` is `"unsupported"`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Transaction: Schema.Struct<{
  readonly issuer: Schema.optionalKey<Schema.String>
  readonly clientId: Schema.String
  readonly state: Schema.RedactedFromValue<Schema.String>
  readonly redirectUri: Schema.String
  readonly responseMode: Schema.Literals<readonly ["query", "form_post"]>
  readonly issuerIdentification: Schema.Literals<readonly ["required", "optional", "unsupported"]>
  readonly scopes: Schema.$Array<Schema.String>
  readonly requestedAt: Schema.DateTimeUtcFromMillis
  readonly expiresAt: Schema.DateTimeUtcFromMillis
  readonly pkceVerifier: Schema.optionalKey<Schema.RedactedFromValue<Schema.String>>
  readonly nonce: Schema.optionalKey<Schema.RedactedFromValue<Schema.String>>
  readonly maxAge: Schema.optionalKey<Schema.DurationFromMillis>
  readonly resources: Schema.optionalKey<Schema.$Array<Schema.String>>
}> = Schema.Struct({
  issuer: Schema.optionalKey(V.Issuer),
  clientId: V.text(1024),
  state: Schema.RedactedFromValue(V.text(256)),
  redirectUri: V.Callback,
  responseMode: Schema.Literals(["query", "form_post"]),
  issuerIdentification: Schema.Literals(["required", "optional", "unsupported"]),
  scopes: V.Scopes,
  requestedAt: Schema.DateTimeUtcFromMillis,
  expiresAt: Schema.DateTimeUtcFromMillis,
  pkceVerifier: Schema.optionalKey(Pkce.Verifier),
  nonce: Schema.optionalKey(Schema.RedactedFromValue(V.text(256))),
  maxAge: Schema.optionalKey(Schema.DurationFromMillis),
  resources: Schema.optionalKey(V.Resources)
})

/**
 * A prepared OAuth 2.1 authorization transaction bound to a client and
 * optional authorization-server issuer.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type Transaction = typeof Transaction.Type

/**
 * Output of {@link prepareAuthorization}, {@link authorize}, and
 * `Oidc.authorize`: a redacted authorization URL and its matching
 * {@link Transaction}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Authorization {
  readonly url: Redacted.Redacted<string>
  readonly transaction: Transaction
}

/**
 * Options for {@link authorize}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface AuthorizeOptions {
  readonly redirectUri: string
  readonly scopes: ReadonlyArray<string>
  readonly pkce?: boolean | undefined
  readonly requireAdvertisedPkce?: boolean | undefined
  readonly maxAge?: Duration.Input | undefined
  readonly lifetime?: Duration.Input | undefined
  readonly issuerIdentification?: IssuerIdentificationMode | undefined
  /**
   * Authorization prompt value (for example `"none"`, `"login"`, `"consent"`,
   * `"select_account"`, `"create"`, or space-delimited combinations such as
   * `"login consent"`). Note that `prompt: "login"` is an unverified
   * front-channel parameter unless paired with `{ prompt: "login", maxAge: 0 }`
   * (or PAR).
   */
  readonly prompt?: string | undefined
  readonly loginHint?: string | undefined
  readonly responseMode?: ResponseMode | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}

/**
 * Decoded authorization callback outcome: either a redacted authorization
 * `Code` with optional `scope` and allowlisted `extra` parameters, or a
 * normalized `Error` carrying a closed {@link OAuthError.OAuthErrorCode}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type CallbackOutcome =
  | {
    readonly _tag: "Code"
    readonly code: Redacted.Redacted<string>
    readonly scope?: string | undefined
    readonly extra: Readonly<Record<string, string>>
  }
  | {
    readonly _tag: "Error"
    readonly code: OAuthError.OAuthErrorCode
    readonly rawCode?: string | undefined
  }

/**
 * Decoded authorization callback parameters preserving delivery transport
 * `mode`, redacted `state`, optional RFC 9207 `issuer`, and {@link CallbackOutcome}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface CallbackParams {
  readonly mode: ResponseMode
  readonly state: Redacted.Redacted<string>
  readonly issuer?: string | undefined
  readonly outcome: CallbackOutcome
}

/**
 * Options for {@link callbackParamsFromQuery} and {@link callbackParamsFromFormPost}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface CallbackDecodeOptions {
  /**
   * Additional non-standard parameter names retained in `outcome.extra` (and
   * permitted when `unknownParameters` is `"reject"`). Standard OAuth callback
   * parameters are handled directly and never copied into `extra`.
   */
  readonly allowedParameters?: ReadonlyArray<string> | undefined
  /**
   * Policy for unrecognized parameters outside the standard set and
   * `allowedParameters`. Defaults to `"ignore"` (RFC 6749 §4.1.2).
   */
  readonly unknownParameters?: "ignore" | "reject" | undefined
}

/**
 * Validated authorization callback code result returned by {@link validateCallback}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface CallbackResult {
  readonly code: Redacted.Redacted<string>
  readonly issuer?: string | undefined
  readonly scope?: string | undefined
  readonly extra: Readonly<Record<string, string>>
}

/**
 * Configuration for {@link make} and {@link layer}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface ClientOptions<out R = never, out RR = never> {
  readonly clientId: string
  readonly clientAuth: ClientAuth.Method<R>
  readonly revocationAuth?: ClientAuth.Method<RR> | undefined
  readonly allowUnauthenticatedClientCredentials?: boolean | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxResponseBytes?: number | undefined
}

/**
 * `Discovery`-bound OAuth 2.1 client service with captured `HttpClient` and
 * client authentication methods.
 *
 * @stability unstable
 * @category services
 * @since 4.2.0
 */
export class Client extends Context.Service<
  Client,
  {
    readonly clientId: string
    readonly clientAuthName: string
    readonly authorizationUrl: (options: {
      readonly redirectUri: string
      readonly scopes: ReadonlyArray<string>
      readonly state: string | Redacted.Redacted<string>
      readonly codeChallenge?: string | undefined
      readonly nonce?: string | Redacted.Redacted<string> | undefined
      readonly maxAge?: Duration.Input | undefined
      readonly prompt?: string | undefined
      readonly loginHint?: string | undefined
      readonly responseMode?: ResponseMode | undefined
      readonly resources?: ReadonlyArray<string> | undefined
      readonly parameters?: Readonly<Record<string, string>> | undefined
    }) => Effect.Effect<Redacted.Redacted<string>, OAuthError.OAuthError>
    readonly prepareAuthorization: (options: {
      readonly redirectUri: string
      readonly scopes: ReadonlyArray<string>
      readonly state: string | Redacted.Redacted<string>
      readonly pkce?:
        | {
          readonly verifier: string | Redacted.Redacted<string>
          readonly challenge: string
        }
        | undefined
      readonly nonce?: string | Redacted.Redacted<string> | undefined
      readonly requireAdvertisedPkce?: boolean | undefined
      readonly maxAge?: Duration.Input | undefined
      readonly lifetime?: Duration.Input | undefined
      readonly issuerIdentification?: IssuerIdentificationMode | undefined
      readonly prompt?: string | undefined
      readonly loginHint?: string | undefined
      readonly responseMode?: ResponseMode | undefined
      readonly resources?: ReadonlyArray<string> | undefined
      readonly parameters?: Readonly<Record<string, string>> | undefined
    }) => Effect.Effect<Authorization, OAuthError.OAuthError>
    readonly exchangeRaw: (
      grant: Grant.Grant
    ) => Effect.Effect<Grant.TokenReceipt, OAuthError.OAuthError>
    readonly exchange: (
      grant: Grant.Grant,
      options?: {
        readonly expectedTokenType?: string | ReadonlyArray<string> | undefined
      }
    ) => Effect.Effect<Grant.TokenSet, OAuthError.OAuthError>
    readonly revoke: (options: {
      readonly token: string | Redacted.Redacted<string>
      readonly tokenTypeHint?: "access_token" | "refresh_token" | undefined
    }) => Effect.Effect<void, OAuthError.OAuthError>
  }
>()("effect/oauth/OAuth/Client") {}

const utf8Encoder = new TextEncoder()
const utf8DecoderIgnoreBom = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const maxTokenRequestBytes = 131072
const maxAuthorizationUrlLength = 16384
const defaultMaxResponseBytes = 1048576

const ResponseModeSchema = Schema.Literals(["query", "form_post"])
const IssuerIdentificationSchema = Schema.Literals(["required", "optional", "unsupported"])
const TokenTypeHintSchema = Schema.Literals(["access_token", "refresh_token"])

const PromptSchema = V.text(256).check(
  Schema.makeFilter((value) => {
    if (value !== value.trim()) return false
    const tokens = value.split(" ")

    if (tokens.some((token) => token.length === 0 || !/^[\x21-\x7e]+$/u.test(token))) {
      return false
    }
    if (new Set(tokens).size !== tokens.length) return false

    return !(tokens.includes("none") && tokens.length > 1)
  })
)

// Block only parameters directly managed by authorization URL assembly or
// confidential client credentials; allow extensions such as `id_token_hint`,
// `authorization_details`, `request_uri`, `request`, `login_hint_token`, etc.
const authorizationReservedParams: ReadonlySet<string> = new Set([
  "client_id",
  "client_secret",
  "client_assertion",
  "client_assertion_type",
  "redirect_uri",
  "response_type",
  "response_mode",
  "state",
  "code_challenge",
  "code_challenge_method",
  "nonce",
  "scope",
  "max_age",
  "prompt",
  "login_hint"
])

const AuthorizationParameters = V.ExtraParameters(authorizationReservedParams)

const Terminal = Schema.Struct({
  error: V.text(128),
  error_description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
  error_uri: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048)))
})

const invalidResponse = (
  endpoint: OAuthError.InvalidResponse["endpoint"],
  status: number,
  description: string
): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.InvalidResponse({ endpoint, status, description })
  })

const decodeNonEmptySecret = (
  value: string | Redacted.Redacted<string>,
  maxLength: number,
  name: string,
  requireWellFormedUnicode = false
): Effect.Effect<string, OAuthError.OAuthError> =>
  V.revealString(value, () => V.invalidArgument(`${name} is unavailable`)).pipe(
    Effect.filterOrFail(
      (item) =>
        item.length > 0 &&
        item.length <= maxLength &&
        (!requireWellFormedUnicode || V.isWellFormedUnicode(item)),
      () => V.invalidArgument(`Invalid ${name}`)
    )
  )

const buildAuthorizationUrl = Effect.fnUntraced(function*(
  authorizationEndpoint: string,
  clientId: string,
  input: {
    readonly redirectUri: string
    readonly scopes: ReadonlyArray<string>
    readonly state: string
    readonly codeChallenge?: string | undefined
    readonly nonce?: string | undefined
    readonly maxAgeSeconds?: number | undefined
    readonly prompt?: string | undefined
    readonly loginHint?: string | undefined
    readonly responseMode?: ResponseMode | undefined
    readonly resources?: ReadonlyArray<string> | undefined
    readonly parameters?: Readonly<Record<string, string>> | undefined
  }
): Effect.fn.Return<Redacted.Redacted<string>, OAuthError.OAuthError> {
  const url = new URL(authorizationEndpoint)
  const body = new URLSearchParams(input.parameters)

  for (const resource of input.resources ?? []) body.append("resource", resource)

  body.set("client_id", clientId)
  body.set("redirect_uri", input.redirectUri)
  body.set("response_type", "code")
  if (input.responseMode === "form_post") body.set("response_mode", "form_post")
  if (input.scopes.length > 0) body.set("scope", input.scopes.join(" "))
  body.set("state", input.state)
  if (input.codeChallenge !== undefined) {
    body.set("code_challenge", input.codeChallenge)
    body.set("code_challenge_method", "S256")
  }
  if (input.nonce !== undefined) body.set("nonce", input.nonce)
  if (input.maxAgeSeconds !== undefined) body.set("max_age", String(input.maxAgeSeconds))
  if (input.prompt !== undefined) body.set("prompt", input.prompt)
  if (input.loginHint !== undefined) body.set("login_hint", input.loginHint)

  for (const [key, item] of body) url.searchParams.append(key, item)
  if (url.href.length > maxAuthorizationUrlLength) {
    return yield* V.invalidArgument("Authorization URL exceeds maximum length")
  }

  return Redacted.make(url.href)
})

const parseSharedAuthOptions = Effect.fnUntraced(function*(options: {
  readonly redirectUri: string
  readonly scopes: ReadonlyArray<string>
  readonly state: string | Redacted.Redacted<string>
  readonly nonce?: string | Redacted.Redacted<string> | undefined
  readonly maxAge?: Duration.Input | undefined
  readonly prompt?: string | undefined
  readonly loginHint?: string | undefined
  readonly responseMode?: ResponseMode | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}) {
  const redirectUri = yield* V.configuration(
    V.Callback,
    options.redirectUri,
    "Invalid redirectUri"
  )

  const scopes = yield* V.configuration(V.Scopes, options.scopes, "Invalid authorization scopes")
  const state = yield* decodeNonEmptySecret(options.state, 256, "state", true)

  const nonce = options.nonce === undefined
    ? undefined
    : yield* decodeNonEmptySecret(options.nonce, 256, "nonce", true)

  const maxAgeSeconds = options.maxAge === undefined
    ? undefined
    : yield* V.wholeSeconds("maxAge", options.maxAge)

  const prompt = options.prompt === undefined
    ? undefined
    : yield* V.configuration(PromptSchema, options.prompt, "Invalid prompt")

  const loginHint = options.loginHint === undefined
    ? undefined
    : yield* V.configuration(V.text(1024), options.loginHint, "Invalid loginHint")

  const responseMode = options.responseMode === undefined
    ? undefined
    : yield* V.configuration(ResponseModeSchema, options.responseMode, "Invalid responseMode")

  const resources = options.resources === undefined
    ? undefined
    : yield* V.configuration(V.Resources, options.resources, "Invalid authorization resources")

  const parameters = options.parameters === undefined
    ? undefined
    : yield* V.configuration(
      AuthorizationParameters,
      options.parameters,
      "Invalid authorization parameters"
    )

  return {
    redirectUri,
    scopes,
    state,
    nonce,
    maxAgeSeconds,
    prompt,
    loginHint,
    responseMode,
    resources,
    parameters
  }
})

const encodeFormRequest = Effect.fnUntraced(function*(
  endpointUrl: string,
  prepared: ClientAuth.PreparedRequest
): Effect.fn.Return<HttpClientRequest.HttpClientRequest, OAuthError.OAuthError> {
  const body = new URLSearchParams()

  for (const [key, value] of prepared.parameters) {
    body.append(key, value)
  }

  const encoded = body.toString()

  if (utf8Encoder.encode(encoded).length > maxTokenRequestBytes) {
    return yield* V.invalidArgument("Encoded token request body exceeds maximum size")
  }

  let request = HttpClientRequest.post(endpointUrl).pipe(HttpClientRequest.acceptJson)

  for (const [name, value] of Object.entries(prepared.headers)) {
    request = HttpClientRequest.setHeader(request, name, value)
  }

  return HttpClientRequest.bodyText(
    request,
    encoded,
    "application/x-www-form-urlencoded;charset=UTF-8"
  )
})

const discoveryFailed = (description: string): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.DiscoveryFailed({ description })
  })

const resolveMetadataEndpoint = Effect.fnUntraced(function*(
  metadata: Discovery.Metadata,
  requiredEndpoint: "authorization" | "token" | "revocation"
): Effect.fn.Return<{ readonly issuer: string; readonly endpoint: string }, OAuthError.OAuthError> {
  const rawEndpoint = requiredEndpoint === "authorization"
    ? metadata.authorization_endpoint
    : requiredEndpoint === "token"
    ? metadata.token_endpoint
    : metadata.revocation_endpoint

  if (rawEndpoint === undefined) {
    return yield* discoveryFailed(
      `Discovery metadata does not include ${requiredEndpoint}_endpoint`
    )
  }

  if (!V.isValidEndpoint(rawEndpoint)) {
    return yield* discoveryFailed(`Discovery metadata ${requiredEndpoint}_endpoint is invalid`)
  }

  if (!V.endpointMatchesIssuer(metadata.issuer, rawEndpoint)) {
    return yield* discoveryFailed(
      `Discovery metadata ${requiredEndpoint}_endpoint scheme does not match issuer`
    )
  }

  return { issuer: metadata.issuer, endpoint: rawEndpoint }
})

const prepareAuthorizationCore = Effect.fnUntraced(function*(options: {
  readonly authorizationEndpoint: string
  readonly clientId: string
  readonly issuer?: string | undefined
  readonly redirectUri: string
  readonly scopes: ReadonlyArray<string>
  readonly state: string | Redacted.Redacted<string>
  readonly pkce?:
    | {
      readonly verifier: string | Redacted.Redacted<string>
      readonly challenge: string
    }
    | undefined
  readonly nonce?: string | Redacted.Redacted<string> | undefined
  readonly maxAge?: Duration.Input | undefined
  readonly lifetime?: Duration.Input | undefined
  readonly issuerIdentification: IssuerIdentificationMode
  readonly prompt?: string | undefined
  readonly loginHint?: string | undefined
  readonly responseMode?: ResponseMode | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}): Effect.fn.Return<Authorization, OAuthError.OAuthError> {
  const shared = yield* parseSharedAuthOptions(options)
  const lifetimeMs = yield* V.positiveFiniteMillis("lifetime", options.lifetime ?? "10 minutes")

  let pkceVerifier: string | undefined
  let codeChallenge: string | undefined

  if (options.pkce !== undefined) {
    const rawVerifier = yield* V.revealString(
      options.pkce.verifier,
      () => V.invalidArgument("PKCE verifier is unavailable")
    )

    yield* V.configuration(V.Verifier, Redacted.make(rawVerifier), "Invalid PKCE verifier")
    codeChallenge = yield* V.configuration(
      V.Challenge,
      options.pkce.challenge,
      "Invalid PKCE challenge"
    )
    pkceVerifier = rawVerifier
  }

  if (options.issuerIdentification !== "unsupported" && options.issuer === undefined) {
    return yield* V.invalidArgument(
      "issuer is required when issuerIdentification is \"required\" or \"optional\""
    )
  }

  // Bind the complete effective ordered resource list (endpoint query
  // `resource`s, `parameters.resource`, and `options.resources`) so URL and
  // Transaction cannot disagree.
  const endpointResources = new URL(options.authorizationEndpoint).searchParams.getAll("resource")
  let parameterResource: string | undefined

  if (shared.parameters !== undefined) {
    for (const [key, value] of Object.entries(shared.parameters)) {
      if (key === "resource") {
        parameterResource = value
      } else if (key.toLowerCase() === "resource") {
        return yield* V.invalidArgument("Invalid authorization resource parameter")
      }
    }
  }

  const combinedResources = [
    ...endpointResources,
    ...(parameterResource === undefined ? [] : [parameterResource]),
    ...(shared.resources ?? [])
  ]

  const effectiveResources = combinedResources.length === 0
    ? undefined
    : yield* V.configuration(V.Resources, combinedResources, "Invalid authorization resources")

  const responseMode: ResponseMode = shared.responseMode ?? "query"

  const nowMillis = yield* Clock.currentTimeMillis
  const requestedAt = DateTime.make(nowMillis)
  const expiresAt = DateTime.make(nowMillis + lifetimeMs)

  if (Option.isNone(requestedAt) || Option.isNone(expiresAt)) {
    return yield* V.invalidArgument(
      "Authorization transaction lifetime produces an invalid expiration"
    )
  }

  const url = yield* buildAuthorizationUrl(options.authorizationEndpoint, options.clientId, {
    ...shared,
    responseMode,
    codeChallenge
  })

  const transaction: Transaction = {
    ...(options.issuer === undefined ? {} : { issuer: options.issuer }),
    clientId: options.clientId,
    state: Redacted.make(shared.state),
    redirectUri: shared.redirectUri,
    responseMode,
    issuerIdentification: options.issuerIdentification,
    scopes: [...shared.scopes],
    requestedAt: requestedAt.value,
    expiresAt: expiresAt.value,
    ...(pkceVerifier === undefined ? {} : { pkceVerifier: Redacted.make(pkceVerifier) }),
    ...(shared.nonce === undefined ? {} : { nonce: Redacted.make(shared.nonce) }),
    ...(shared.maxAgeSeconds === undefined
      ? {}
      : { maxAge: Duration.seconds(shared.maxAgeSeconds) }),
    ...(effectiveResources === undefined ? {} : { resources: [...effectiveResources] })
  }

  return { url, transaction }
})

const exchangeRawCore = Effect.fnUntraced(function*<R>(
  http: HttpClient.HttpClient,
  options: {
    readonly tokenEndpoint: string
    readonly clientId: string
    readonly clientAuth: ClientAuth.Method<R>
    readonly grant: Grant.Grant
    readonly issuer?: string | undefined
    readonly allowUnauthenticatedClientCredentials: boolean
    readonly requestLimits: Transport.Options
  }
): Effect.fn.Return<Grant.TokenReceipt, OAuthError.OAuthError, R> {
  const resolved = yield* InternalGrant.resolveGrant(options.grant)

  if (
    resolved.grantType.trim() === "client_credentials" &&
    options.clientAuth.name === "none" &&
    !options.allowUnauthenticatedClientCredentials
  ) {
    return yield* V.invalidArgument("client_credentials grant requires client authentication")
  }

  if (resolved.clientId !== undefined && resolved.clientId !== options.clientId) {
    return yield* V.invalidArgument("Grant clientId does not match OAuth client")
  }

  if (resolved.issuer !== undefined && resolved.issuer !== options.issuer) {
    return yield* V.invalidArgument("Grant issuer does not match authorization server")
  }

  const endpointUrl = new URL(options.tokenEndpoint).href

  const request = yield* ClientAuth.withPreparedRequest(
    options.clientAuth,
    {
      clientId: options.clientId,
      endpoint: endpointUrl,
      ...(options.issuer === undefined ? {} : { issuer: options.issuer })
    },
    [
      ...resolved.leadingParameters,
      ["grant_type", resolved.grantType],
      ...resolved.trailingParameters
    ],
    (prepared) => encodeFormRequest(endpointUrl, prepared),
    { forbidGrantType: true }
  )

  const response = yield* Transport.request(http, request, options.requestLimits, "token")

  return yield* Transport.json(response, "token")
})

const revokeCore = Effect.fnUntraced(function*<R>(
  http: HttpClient.HttpClient,
  options: {
    readonly revocationEndpoint: string
    readonly clientId: string
    readonly clientAuth: ClientAuth.Method<R>
    readonly token: string | Redacted.Redacted<string>
    readonly tokenTypeHint?: "access_token" | "refresh_token" | undefined
    readonly issuer?: string | undefined
    readonly requestLimits: Transport.Options
  }
): Effect.fn.Return<void, OAuthError.OAuthError, R> {
  const token = yield* decodeNonEmptySecret(options.token, 16384, "token")

  const tokenTypeHint = options.tokenTypeHint === undefined
    ? undefined
    : yield* V.configuration(TokenTypeHintSchema, options.tokenTypeHint, "Invalid tokenTypeHint")

  const endpointUrl = new URL(options.revocationEndpoint).href
  const baseParams: Array<readonly [string, string]> = [["token", token]]

  if (tokenTypeHint !== undefined) {
    baseParams.push(["token_type_hint", tokenTypeHint])
  }

  const request = yield* ClientAuth.withPreparedRequest(
    options.clientAuth,
    {
      clientId: options.clientId,
      endpoint: endpointUrl,
      ...(options.issuer === undefined ? {} : { issuer: options.issuer })
    },
    baseParams,
    (prepared) => encodeFormRequest(endpointUrl, prepared),
    { forbidGrantType: false }
  )

  const response = yield* Transport.request(http, request, options.requestLimits, "revocation")

  if (response.status === 200) return

  if (response.status >= 400 && response.status < 500 && Transport.isJson(response.contentType)) {
    const parsed = yield* Transport.json(response, "revocation").pipe(
      Effect.flatMap((document) => V.reveal(document.body)),
      Effect.flatMap((raw) => V.decode(Terminal, raw)),
      Effect.option
    )

    if (parsed._tag === "Some") {
      return yield* new OAuthError.OAuthError({
        reason: new OAuthError.EndpointError({
          endpoint: "revocation",
          status: response.status,
          ...V.normalizeOAuthErrorCode(parsed.value.error)
        })
      })
    }
  }

  return yield* invalidResponse(
    "revocation",
    response.status,
    "Unexpected revocation response status"
  )
})

const parseTransportLimits = Effect.fnUntraced(function*(options: {
  readonly timeout?: Duration.Input | undefined
  readonly maxResponseBytes?: number | undefined
}): Effect.fn.Return<Transport.Options, OAuthError.OAuthError> {
  const timeoutMs = yield* V.positiveFiniteMillis("timeout", options.timeout ?? "10 seconds")
  const maxResponseBytes = yield* V.positiveInteger(
    "maxResponseBytes",
    options.maxResponseBytes ?? defaultMaxResponseBytes
  )

  if (maxResponseBytes > defaultMaxResponseBytes) {
    return yield* V.invalidArgument(
      `maxResponseBytes must not exceed ${defaultMaxResponseBytes} bytes`
    )
  }

  return { timeoutMs, maxResponseBytes }
})

/**
 * Builds a low-level OAuth 2.1 authorization URL directly from an explicit
 * `authorizationEndpoint` and `clientId`, requiring no `Discovery` or `Client`
 * service.
 *
 * **Example** (Building a stateless authorization URL)
 *
 * ```ts import.meta.vitest
 * import { Effect, Redacted } from "effect"
 * import { OAuth } from "effect/oauth"
 *
 * const url = await Effect.runPromise(
 *   OAuth.authorizationUrl({
 *     authorizationEndpoint: "https://provider.example/authorize",
 *     clientId: "client-1",
 *     redirectUri: "https://app.example/callback",
 *     scopes: ["read:user"],
 *     state: Redacted.make("csrf-state")
 *   })
 * )
 * new URL(Redacted.value(url)).searchParams.get("client_id") // => "client-1"
 * ```
 *
 * @stability unstable
 * @category authorization
 * @since 4.2.0
 */
export const authorizationUrl = Effect.fnUntraced(function*(options: {
  readonly authorizationEndpoint: string
  readonly clientId: string
  readonly redirectUri: string
  readonly scopes: ReadonlyArray<string>
  readonly state: string | Redacted.Redacted<string>
  readonly codeChallenge?: string | undefined
  readonly nonce?: string | Redacted.Redacted<string> | undefined
  readonly maxAge?: Duration.Input | undefined
  readonly prompt?: string | undefined
  readonly loginHint?: string | undefined
  readonly responseMode?: ResponseMode | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}): Effect.fn.Return<Redacted.Redacted<string>, OAuthError.OAuthError> {
  const endpoint = yield* V.configuration(
    V.Endpoint,
    options.authorizationEndpoint,
    "Invalid authorizationEndpoint"
  )
  const clientId = yield* V.configuration(V.text(1024), options.clientId, "Invalid OAuth clientId")
  const shared = yield* parseSharedAuthOptions(options)
  const codeChallenge = options.codeChallenge === undefined
    ? undefined
    : yield* V.configuration(V.Challenge, options.codeChallenge, "Invalid codeChallenge")

  return yield* buildAuthorizationUrl(endpoint, clientId, {
    ...shared,
    codeChallenge
  })
})

/**
 * Prepares a redacted authorization URL and matching {@link Transaction}
 * directly from an explicit `authorizationEndpoint` and `clientId`, requiring
 * no `Discovery` or `Client` service.
 *
 * **Details**
 *
 * `issuer` is optional for pure OAuth 2.0 providers when `issuerIdentification`
 * is `"unsupported"`. When omitted, `issuerIdentification` defaults to
 * `"optional"` if `issuer` is provided and `"unsupported"` otherwise.
 *
 * @stability unstable
 * @category authorization
 * @since 4.2.0
 */
export const prepareAuthorization = Effect.fnUntraced(function*(options: {
  readonly authorizationEndpoint: string
  readonly clientId: string
  readonly issuer?: string | undefined
  readonly redirectUri: string
  readonly scopes: ReadonlyArray<string>
  readonly state: string | Redacted.Redacted<string>
  readonly pkce?:
    | {
      readonly verifier: string | Redacted.Redacted<string>
      readonly challenge: string
    }
    | undefined
  readonly nonce?: string | Redacted.Redacted<string> | undefined
  readonly maxAge?: Duration.Input | undefined
  readonly lifetime?: Duration.Input | undefined
  readonly issuerIdentification?: IssuerIdentificationMode | undefined
  readonly prompt?: string | undefined
  readonly loginHint?: string | undefined
  readonly responseMode?: ResponseMode | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}): Effect.fn.Return<Authorization, OAuthError.OAuthError> {
  const endpoint = yield* V.configuration(
    V.Endpoint,
    options.authorizationEndpoint,
    "Invalid authorizationEndpoint"
  )
  const clientId = yield* V.configuration(V.text(1024), options.clientId, "Invalid OAuth clientId")
  const issuer = options.issuer === undefined
    ? undefined
    : yield* V.configuration(V.Issuer, options.issuer, "Invalid OAuth issuer")

  if (issuer !== undefined && !V.endpointMatchesIssuer(issuer, endpoint)) {
    return yield* V.invalidArgument("authorizationEndpoint scheme does not match issuer")
  }

  const issuerIdentification = options.issuerIdentification === undefined
    ? issuer === undefined ? "unsupported" : "optional"
    : yield* V.configuration(
      IssuerIdentificationSchema,
      options.issuerIdentification,
      "Invalid issuerIdentification"
    )

  return yield* prepareAuthorizationCore({
    ...options,
    authorizationEndpoint: endpoint,
    clientId,
    issuer,
    issuerIdentification
  })
})

/**
 * Sends a single-attempt token request directly to an explicit `tokenEndpoint`
 * and returns the raw private {@link Grant.TokenReceipt}. Requires only
 * `HttpClient` and the requirements of `clientAuth`.
 *
 * @stability unstable
 * @category tokens
 * @since 4.2.0
 */
export const exchangeRaw = Effect.fnUntraced(function*<R = never>(options: {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly clientAuth: ClientAuth.Method<R>
  readonly grant: Grant.Grant
  readonly issuer?: string | undefined
  readonly allowUnauthenticatedClientCredentials?: boolean | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxResponseBytes?: number | undefined
}): Effect.fn.Return<Grant.TokenReceipt, OAuthError.OAuthError, HttpClient.HttpClient | R> {
  const tokenEndpoint = yield* V.configuration(
    V.Endpoint,
    options.tokenEndpoint,
    "Invalid tokenEndpoint"
  )
  const clientId = yield* V.configuration(V.text(1024), options.clientId, "Invalid OAuth clientId")
  const issuer = options.issuer === undefined
    ? undefined
    : yield* V.configuration(V.Issuer, options.issuer, "Invalid OAuth issuer")

  if (issuer !== undefined && !V.endpointMatchesIssuer(issuer, tokenEndpoint)) {
    return yield* V.invalidArgument("tokenEndpoint scheme does not match issuer")
  }

  const requestLimits = yield* parseTransportLimits(options)
  const http = yield* HttpClient.HttpClient

  return yield* exchangeRawCore(http, {
    tokenEndpoint,
    clientId,
    clientAuth: options.clientAuth,
    grant: options.grant,
    issuer,
    allowUnauthenticatedClientCredentials: options.allowUnauthenticatedClientCredentials ?? false,
    requestLimits
  })
})

/**
 * Sends a single-attempt token request directly to an explicit `tokenEndpoint`
 * and parses the receipt into a {@link Grant.TokenSet}.
 *
 * @stability unstable
 * @category tokens
 * @since 4.2.0
 */
export const exchange = Effect.fnUntraced(function*<R = never>(options: {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly clientAuth: ClientAuth.Method<R>
  readonly grant: Grant.Grant
  readonly issuer?: string | undefined
  readonly allowUnauthenticatedClientCredentials?: boolean | undefined
  readonly expectedTokenType?: string | ReadonlyArray<string> | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxResponseBytes?: number | undefined
}): Effect.fn.Return<Grant.TokenSet, OAuthError.OAuthError, HttpClient.HttpClient | R> {
  const receipt = yield* exchangeRaw(options)

  return yield* Grant.parseTokens(
    receipt,
    options.expectedTokenType === undefined
      ? undefined
      : { expectedTokenType: options.expectedTokenType }
  )
})

/**
 * Revokes an access or refresh token (RFC 7009) directly against an explicit
 * `revocationEndpoint`. Requires only `HttpClient` and the requirements of
 * `clientAuth`.
 *
 * @stability unstable
 * @category tokens
 * @since 4.2.0
 */
export const revoke = Effect.fnUntraced(function*<R = never>(options: {
  readonly revocationEndpoint: string
  readonly clientId: string
  readonly clientAuth: ClientAuth.Method<R>
  readonly token: string | Redacted.Redacted<string>
  readonly tokenTypeHint?: "access_token" | "refresh_token" | undefined
  readonly issuer?: string | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxResponseBytes?: number | undefined
}): Effect.fn.Return<void, OAuthError.OAuthError, HttpClient.HttpClient | R> {
  const revocationEndpoint = yield* V.configuration(
    V.Endpoint,
    options.revocationEndpoint,
    "Invalid revocationEndpoint"
  )
  const clientId = yield* V.configuration(V.text(1024), options.clientId, "Invalid OAuth clientId")
  const issuer = options.issuer === undefined
    ? undefined
    : yield* V.configuration(V.Issuer, options.issuer, "Invalid OAuth issuer")

  if (issuer !== undefined && !V.endpointMatchesIssuer(issuer, revocationEndpoint)) {
    return yield* V.invalidArgument("revocationEndpoint scheme does not match issuer")
  }

  const requestLimits = yield* parseTransportLimits(options)
  const http = yield* HttpClient.HttpClient

  return yield* revokeCore(http, {
    revocationEndpoint,
    clientId,
    clientAuth: options.clientAuth,
    token: options.token,
    tokenTypeHint: options.tokenTypeHint,
    issuer,
    requestLimits
  })
})

/**
 * Builds a `Discovery`-bound OAuth 2.1 {@link Client} service.
 *
 * **Details**
 *
 * Options are validated eagerly with zero network I/O during construction.
 * Supply an `HttpClient` without retry, redirect, or cookie middleware.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const make = Effect.fnUntraced(function*<R = never, RR = never>(
  options: ClientOptions<R, RR>
): Effect.fn.Return<
  Client["Service"],
  OAuthError.OAuthError,
  Discovery.Discovery | HttpClient.HttpClient | R | RR
> {
  const clientId = yield* V.configuration(V.text(1024), options.clientId, "Invalid OAuth clientId")

  const clientAuthName = yield* V.configuration(
    V.text(64),
    options.clientAuth.name,
    "Invalid clientAuth method name"
  )

  const clientAuth = options.clientAuth

  let revocationAuth: ClientAuth.Method<R | RR> = clientAuth

  if (options.revocationAuth !== undefined) {
    yield* V.configuration(
      V.text(64),
      options.revocationAuth.name,
      "Invalid revocationAuth method name"
    )
    revocationAuth = options.revocationAuth
  }

  const allowUnauthenticatedClientCredentials = options.allowUnauthenticatedClientCredentials ?? false
  const requestLimits = yield* parseTransportLimits(options)
  const discovery = yield* Discovery.Discovery
  const http = yield* Transport.capture
  const authContext = Context.omit(Tracer.ParentSpan)(yield* Effect.context<R | RR>()) as Context.Context<R | RR>
  const withAuthContext = <A, E>(
    effect: Effect.Effect<A, E, R | RR>
  ): Effect.Effect<A, E> => Effect.updateContext(effect, (current) => Context.merge(authContext, current))

  const clientAuthorizationUrl = Effect.fnUntraced(function*(input: {
    readonly redirectUri: string
    readonly scopes: ReadonlyArray<string>
    readonly state: string | Redacted.Redacted<string>
    readonly codeChallenge?: string | undefined
    readonly nonce?: string | Redacted.Redacted<string> | undefined
    readonly maxAge?: Duration.Input | undefined
    readonly prompt?: string | undefined
    readonly loginHint?: string | undefined
    readonly responseMode?: ResponseMode | undefined
    readonly resources?: ReadonlyArray<string> | undefined
    readonly parameters?: Readonly<Record<string, string>> | undefined
  }): Effect.fn.Return<Redacted.Redacted<string>, OAuthError.OAuthError> {
    const shared = yield* parseSharedAuthOptions(input)

    const codeChallenge = input.codeChallenge === undefined
      ? undefined
      : yield* V.configuration(V.Challenge, input.codeChallenge, "Invalid codeChallenge")

    const metadata = yield* discovery.resolve
    const { endpoint } = yield* resolveMetadataEndpoint(metadata, "authorization")

    return yield* buildAuthorizationUrl(endpoint, clientId, {
      ...shared,
      codeChallenge
    })
  })

  const clientPrepareAuthorization = Effect.fnUntraced(function*(input: {
    readonly redirectUri: string
    readonly scopes: ReadonlyArray<string>
    readonly state: string | Redacted.Redacted<string>
    readonly pkce?:
      | {
        readonly verifier: string | Redacted.Redacted<string>
        readonly challenge: string
      }
      | undefined
    readonly nonce?: string | Redacted.Redacted<string> | undefined
    readonly requireAdvertisedPkce?: boolean | undefined
    readonly maxAge?: Duration.Input | undefined
    readonly lifetime?: Duration.Input | undefined
    readonly issuerIdentification?: IssuerIdentificationMode | undefined
    readonly prompt?: string | undefined
    readonly loginHint?: string | undefined
    readonly responseMode?: ResponseMode | undefined
    readonly resources?: ReadonlyArray<string> | undefined
    readonly parameters?: Readonly<Record<string, string>> | undefined
  }): Effect.fn.Return<Authorization, OAuthError.OAuthError> {
    const requireAdvertisedPkce = input.requireAdvertisedPkce ?? false

    const requestedIssuerIdentification = input.issuerIdentification === undefined
      ? undefined
      : yield* V.configuration(
        IssuerIdentificationSchema,
        input.issuerIdentification,
        "Invalid issuerIdentification"
      )

    if (input.pkce === undefined && clientAuthName === "none") {
      return yield* V.invalidArgument("Public clients require PKCE")
    }

    // Resolve discovery metadata once so URL and Transaction derive from the
    // exact same snapshot.
    const metadata = yield* discovery.resolve

    if (metadata.require_pushed_authorization_requests === true) {
      return yield* discoveryFailed(
        "Authorization server requires pushed authorization requests (PAR)"
      )
    }

    const { issuer, endpoint } = yield* resolveMetadataEndpoint(metadata, "authorization")

    if (input.pkce !== undefined) {
      const supportedPkce = metadata.code_challenge_methods_supported

      if (supportedPkce !== undefined) {
        if (!supportedPkce.includes("S256")) {
          return yield* discoveryFailed("Authorization server does not support S256 PKCE")
        }
      } else if (requireAdvertisedPkce) {
        return yield* discoveryFailed(
          "Authorization server does not advertise S256 PKCE support"
        )
      }
    }

    let issuerIdentification: IssuerIdentificationMode

    if (metadata.authorization_response_iss_parameter_supported === true) {
      if (
        requestedIssuerIdentification !== undefined &&
        requestedIssuerIdentification !== "required"
      ) {
        return yield* V.invalidArgument(
          "Cannot downgrade issuerIdentification when server advertises iss support"
        )
      }
      issuerIdentification = "required"
    } else {
      issuerIdentification = requestedIssuerIdentification ?? "optional"
    }

    return yield* prepareAuthorizationCore({
      ...input,
      authorizationEndpoint: endpoint,
      clientId,
      issuer,
      issuerIdentification
    })
  })

  const clientExchangeRaw = Effect.fnUntraced(function*(
    grant: Grant.Grant
  ): Effect.fn.Return<Grant.TokenReceipt, OAuthError.OAuthError> {
    const metadata = yield* discovery.resolve
    const { issuer, endpoint } = yield* resolveMetadataEndpoint(metadata, "token")

    return yield* withAuthContext(
      exchangeRawCore(http, {
        tokenEndpoint: endpoint,
        clientId,
        clientAuth,
        grant,
        issuer,
        allowUnauthenticatedClientCredentials,
        requestLimits
      })
    )
  })

  const clientExchange = (
    grant: Grant.Grant,
    exchangeOptions?: {
      readonly expectedTokenType?: string | ReadonlyArray<string> | undefined
    }
  ): Effect.Effect<Grant.TokenSet, OAuthError.OAuthError> =>
    Effect.flatMap(clientExchangeRaw(grant), (receipt) => Grant.parseTokens(receipt, exchangeOptions))

  const clientRevoke = Effect.fnUntraced(function*(input: {
    readonly token: string | Redacted.Redacted<string>
    readonly tokenTypeHint?: "access_token" | "refresh_token" | undefined
  }): Effect.fn.Return<void, OAuthError.OAuthError> {
    const metadata = yield* discovery.resolve
    const { issuer, endpoint } = yield* resolveMetadataEndpoint(metadata, "revocation")

    return yield* withAuthContext(
      revokeCore(http, {
        revocationEndpoint: endpoint,
        clientId,
        clientAuth: revocationAuth,
        token: input.token,
        tokenTypeHint: input.tokenTypeHint,
        issuer,
        requestLimits
      })
    )
  })

  return Client.of({
    clientId,
    clientAuthName,
    authorizationUrl: clientAuthorizationUrl,
    prepareAuthorization: clientPrepareAuthorization,
    exchangeRaw: clientExchangeRaw,
    exchange: clientExchange,
    revoke: clientRevoke
  })
})

/**
 * Layer that provides {@link Client} built by {@link make}.
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layer = <R = never, RR = never>(
  options: ClientOptions<R, RR>
): Layer.Layer<
  Client,
  OAuthError.OAuthError,
  Discovery.Discovery | HttpClient.HttpClient | R | RR
> => Layer.effect(Client, make(options))

/**
 * Generates fresh `state` and optional PKCE `S256` entropy (`pkce` defaults to
 * `true`) and prepares an {@link Authorization} through the registered
 * {@link Client} service.
 *
 * @stability unstable
 * @category authorization
 * @since 4.2.0
 */
export const authorize = Effect.fnUntraced(function*(
  options: AuthorizeOptions
): Effect.fn.Return<
  Authorization,
  OAuthError.OAuthError,
  Client | Digest.Digest | SecureRandom.SecureRandom
> {
  const client = yield* Client
  const usePkce = options.pkce ?? true

  if (!usePkce && client.clientAuthName === "none") {
    return yield* V.invalidArgument("Public clients require PKCE")
  }

  const random = yield* SecureRandom.SecureRandom
  const stateBytes = yield* random.randomBytes(32)
  const state = Redacted.make(Base64Url.encode(stateBytes))

  stateBytes.fill(0)

  const pkce = usePkce ? yield* Pkce.generate : undefined
  const { pkce: _pkce, ...rest } = options

  return yield* client.prepareAuthorization({
    ...rest,
    state,
    ...(pkce === undefined ? {} : { pkce })
  })
})

const maxCallbackParams = 32
const maxAllowedCallbackParameters = 256
const maxCallbackValueLength = 4096
const maxCallbackScopeLength = 16384
const maxCallbackQueryLength = 262144
const defaultMaxFormPostBytes = 16384
const maxCallbackClockToleranceMillis = 300_000

// RFC 6749 Appendix A.11: code = 1*VSCHAR (%x20-7E).
const authorizationCodePattern = /^[\x20-\x7e]+$/

// RFC 6749 §4.1.2.1: error values MUST NOT include characters outside %x20-21 / %x23-5B / %x5D-7E.
const authorizationErrorPattern = /^[\x20\x21\x23-\x5b\x5d-\x7e]+$/

// Callback issuer equality matches the issuance issuer contract without
// imposing Discovery's URL/no-query/no-well-known restrictions.
const CallbackIssuer = V.text(2048).check(
  // oxlint-disable-next-line no-control-regex -- Reject whitespace, backslash, and ASCII controls.
  Schema.isPattern(/^[^\s\\\u0000-\u001f\u007f]+$/),
  Schema.makeFilter((value) => V.isWellFormedUnicode(value))
)

const standardCallbackParameters: ReadonlySet<string> = new Set([
  "state",
  "code",
  "error",
  "error_description",
  "error_uri",
  "iss",
  "scope"
])

const forbiddenCallbackParameters: ReadonlySet<string> = new Set([
  "access_token",
  "id_token",
  "token",
  "token_type",
  "expires_in",
  "response"
])

const forbiddenCallbackKeys: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype"
])

const callbackRejected = (reason: OAuthError.CallbackRejected["reason"]): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.CallbackRejected({ reason })
  })

const parseCallbackDecodeOptions = Effect.fnUntraced(function*(
  options: CallbackDecodeOptions | undefined
): Effect.fn.Return<
  {
    readonly allowed: ReadonlySet<string>
    readonly unknownParameters: "ignore" | "reject"
  },
  OAuthError.OAuthError
> {
  if (options === undefined) {
    return { allowed: new Set<string>(), unknownParameters: "ignore" }
  }

  const unknownParameters = options.unknownParameters ?? "ignore"
  const allowed = new Set<string>()

  if (options.allowedParameters !== undefined) {
    if (options.allowedParameters.length > maxAllowedCallbackParameters) {
      return yield* V.invalidArgument("Invalid allowedParameters")
    }

    for (const key of options.allowedParameters) {
      if (
        key.length === 0 ||
        key.length > 256 ||
        !V.isWellFormedUnicode(key) ||
        // oxlint-disable-next-line no-control-regex -- Reject control characters in allowed parameter names.
        /[\u0000-\u001f\u007f]/u.test(key) ||
        forbiddenCallbackKeys.has(key) ||
        forbiddenCallbackParameters.has(key.toLowerCase())
      ) {
        return yield* V.invalidArgument("Invalid entry in allowedParameters")
      }
      allowed.add(key)
    }
  }

  return { allowed, unknownParameters }
})

const checkUrlEncodedBounds = Effect.fnUntraced(function*(
  raw: string
): Effect.fn.Return<void, OAuthError.OAuthError> {
  if (raw.length > maxCallbackQueryLength) {
    return yield* callbackRejected("invalidParameters")
  }

  let segments = 0
  let start = 0

  for (let index = 0; index <= raw.length; index++) {
    if (index === raw.length || raw.charCodeAt(index) === 38) {
      if (index > start) {
        segments += 1
        if (segments > maxCallbackParams) {
          return yield* callbackRejected("invalidParameters")
        }
      }
      start = index + 1
    }
  }
})

const parseUrlEncodedString = Effect.fnUntraced(function*(
  raw: string
): Effect.fn.Return<ReadonlyArray<readonly [string, string]>, OAuthError.OAuthError> {
  yield* checkUrlEncodedBounds(raw)

  // Prefix `&` when `raw` starts with `?` so URLSearchParams does not strip a
  // literal leading `?` belonging to the first parameter name.
  const params = new URLSearchParams(raw.startsWith("?") ? `&${raw}` : raw)
  const entries: Array<readonly [string, string]> = []

  for (const [key, value] of params) {
    entries.push([key, value])
  }

  return entries
})

const extractCallbackUrl = Effect.fnUntraced(function*(
  input: string | { readonly href: string },
  allowQueryOnly: boolean
): Effect.fn.Return<readonly [string, URL], OAuthError.OAuthError> {
  const rawUrl = typeof input === "string" ? input : input.href

  if (rawUrl.includes("#")) {
    return yield* callbackRejected("invalidTransport")
  }

  const parsed = yield* Effect.try({
    try: () =>
      (rawUrl.startsWith("/") && !rawUrl.startsWith("//")) ||
        (allowQueryOnly && rawUrl.startsWith("?"))
        ? new URL(rawUrl, "https://callback.invalid")
        : new URL(rawUrl),
    catch: () => callbackRejected("invalidTransport")
  })

  return [rawUrl, parsed] as const
})

const isFormUrlEncodedContentType = (contentType: string | undefined): boolean => {
  if (typeof contentType !== "string") return false
  const parts = contentType.split(";")

  if (parts[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    return false
  }

  for (const rawParam of parts.slice(1)) {
    const param = rawParam.trim()

    if (param.length === 0) continue
    const eq = param.indexOf("=")

    if (eq <= 0) return false
    const name = param.slice(0, eq).trim().toLowerCase()
    let value = param.slice(eq + 1).trim()

    if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\"")) {
      value = value.slice(1, -1)
    }
    if (name === "charset" && value.toLowerCase() !== "utf-8") {
      return false
    }
  }

  return true
}

const decodeCallbackEntries = Effect.fnUntraced(function*(
  mode: ResponseMode,
  entries: ReadonlyArray<readonly [string, string]>,
  options: {
    readonly allowed: ReadonlySet<string>
    readonly unknownParameters: "ignore" | "reject"
  }
): Effect.fn.Return<CallbackParams, OAuthError.OAuthError> {
  const seen = new Set<string>()
  const extra: Record<string, string> = {}
  let count = 0

  let state: string | undefined
  let code: string | undefined
  let error: string | undefined
  let errorDescription: string | undefined
  let errorUri: string | undefined
  let issuer: string | undefined
  let scope: string | undefined

  for (const [key, value] of entries) {
    count += 1
    if (count > maxCallbackParams) {
      return yield* callbackRejected("invalidParameters")
    }

    if (
      key.length === 0 ||
      key.length > 256 ||
      !V.isWellFormedUnicode(key) ||
      !V.isWellFormedUnicode(value)
    ) {
      return yield* callbackRejected("invalidParameters")
    }

    if (seen.has(key)) {
      return yield* callbackRejected("duplicateParameter")
    }
    seen.add(key)

    if (forbiddenCallbackParameters.has(key.toLowerCase())) {
      return yield* callbackRejected("unexpectedParameter")
    }

    const limit = key === "scope" ? maxCallbackScopeLength : maxCallbackValueLength

    if (value.length > limit) {
      return yield* callbackRejected("invalidParameters")
    }

    if (standardCallbackParameters.has(key)) {
      switch (key) {
        case "state":
          state = value
          break
        case "code":
          code = value
          break
        case "error":
          error = value
          break
        case "error_description":
          errorDescription = value
          break
        case "error_uri":
          errorUri = value
          break
        case "iss":
          issuer = value
          break
        case "scope":
          scope = value
          break
      }
    } else if (options.allowed.has(key)) {
      extra[key] = value
    } else if (options.unknownParameters === "reject") {
      return yield* callbackRejected("unexpectedParameter")
    }
  }

  if (state === undefined || state.length === 0) {
    return yield* callbackRejected("missingState")
  }

  if (issuer !== undefined && (issuer.length === 0 || issuer.length > 2048)) {
    return yield* callbackRejected("invalidParameters")
  }

  if ((code !== undefined) === (error !== undefined)) {
    return yield* callbackRejected("invalidParameters")
  }

  let outcome: CallbackOutcome

  if (error !== undefined) {
    if (
      error.length === 0 ||
      error.length > 128 ||
      !authorizationErrorPattern.test(error) ||
      (errorUri !== undefined && errorUri.length > 2048)
    ) {
      return yield* callbackRejected("invalidParameters")
    }

    const normalized = V.normalizeOAuthErrorCode(error)

    outcome = {
      _tag: "Error" as const,
      code: normalized.code,
      ...(normalized.rawCode === undefined ? {} : { rawCode: normalized.rawCode })
    }
  } else {
    if (
      code === undefined ||
      code.length === 0 ||
      !authorizationCodePattern.test(code) ||
      errorDescription !== undefined ||
      errorUri !== undefined
    ) {
      return yield* callbackRejected("invalidParameters")
    }

    outcome = {
      _tag: "Code" as const,
      code: Redacted.make(code),
      ...(scope === undefined ? {} : { scope }),
      extra
    }
  }

  return {
    mode,
    state: Redacted.make(state),
    ...(issuer === undefined ? {} : { issuer }),
    outcome
  }
})

/**
 * Decodes an OAuth 2.1 `query` authorization callback from an absolute URL,
 * path-relative URL (such as `HttpServerRequest.url`), raw `?query` string,
 * `URL`-like `{ href }` object, or key-value iterable (`URLSearchParams`,
 * `UrlParams.UrlParams`).
 *
 * **Details**
 *
 * Enforces parameter count and value length bounds, rejects duplicate keys and
 * front-channel token parameters (`access_token`, `id_token`, `token`,
 * `token_type`, `expires_in`, `response`), requires non-empty `state` and
 * `code` XOR `error`, and redacts `state` and `code` immediately.
 *
 * **Example** (Decoding and validating a relative callback URL)
 *
 * ```ts import.meta.vitest
 * import { Effect, Redacted } from "effect"
 * import { OAuth } from "effect/oauth"
 *
 * const code = await Effect.runPromise(Effect.gen(function*() {
 *   const params = yield* OAuth.callbackParamsFromQuery("/oauth/callback?code=abc&state=s1")
 *   const validated = yield* OAuth.validateCallback(params, {
 *     state: Redacted.make("s1"),
 *     responseMode: "query",
 *     issuerIdentification: "unsupported"
 *   })
 *   return Redacted.value(validated.code)
 * }))
 * code // => "abc"
 * ```
 *
 * @stability unstable
 * @category callbacks
 * @since 4.2.0
 */
export const callbackParamsFromQuery = Effect.fnUntraced(function*(
  input:
    | string
    | { readonly href: string }
    | Iterable<readonly [string, string | Redacted.Redacted<string>]>,
  options?: CallbackDecodeOptions
): Effect.fn.Return<CallbackParams, OAuthError.OAuthError> {
  const parsedOptions = yield* parseCallbackDecodeOptions(options)

  if (typeof input === "string" || "href" in input) {
    const [, url] = yield* extractCallbackUrl(input, true)

    yield* checkUrlEncodedBounds(url.search.startsWith("?") ? url.search.slice(1) : url.search)

    const entries: Array<readonly [string, string]> = []

    for (const [key, value] of url.searchParams) {
      entries.push([key, value])
    }

    return yield* decodeCallbackEntries("query", entries, parsedOptions)
  }

  const entries: Array<readonly [string, string]> = []

  for (const [key, value] of input) {
    if (entries.length >= maxCallbackParams) {
      return yield* callbackRejected("invalidParameters")
    }
    const revealed = yield* V.revealString(
      value,
      () => V.invalidArgument("Callback parameter value is unavailable")
    )
    entries.push([key, revealed])
  }

  return yield* decodeCallbackEntries("query", entries, parsedOptions)
})

/**
 * Decodes an OAuth 2.1 `form_post` authorization callback.
 *
 * **Details**
 *
 * Accepts an absolute URL or path-relative URL (such as `HttpServerRequest.url`),
 * requires an empty URL query string, `application/x-www-form-urlencoded`
 * content type (UTF-8), and a UTF-8 body within `maxBytes` (default `16384`).
 * Applies the same parameter bounds, duplicate-key rejection, and front-channel
 * token rejection as {@link callbackParamsFromQuery}.
 *
 * @stability unstable
 * @category callbacks
 * @since 4.2.0
 */
export const callbackParamsFromFormPost = Effect.fnUntraced(function*(
  options: CallbackDecodeOptions & {
    readonly url: string | { readonly href: string }
    readonly contentType: string | undefined
    readonly body: Uint8Array | string
    readonly maxBytes?: number | undefined
  }
): Effect.fn.Return<CallbackParams, OAuthError.OAuthError> {
  const parsedOptions = yield* parseCallbackDecodeOptions(options)

  const maxBytes = yield* V.positiveInteger(
    "maxBytes",
    options.maxBytes ?? defaultMaxFormPostBytes
  )

  if (maxBytes > defaultMaxResponseBytes) {
    return yield* V.invalidArgument(`maxBytes must not exceed ${defaultMaxResponseBytes} bytes`)
  }

  const [rawUrl, url] = yield* extractCallbackUrl(options.url, false)

  if (rawUrl.includes("?") || url.search !== "") {
    return yield* callbackRejected("invalidTransport")
  }

  if (!isFormUrlEncodedContentType(options.contentType)) {
    return yield* callbackRejected("invalidTransport")
  }

  let bodyText: string

  if (options.body instanceof Uint8Array) {
    if (options.body.byteLength > maxBytes) {
      return yield* callbackRejected("invalidTransport")
    }

    bodyText = yield* Effect.try({
      try: () => utf8DecoderIgnoreBom.decode(options.body as Uint8Array),
      catch: () => callbackRejected("invalidTransport")
    })
  } else {
    if (
      !V.isWellFormedUnicode(options.body) ||
      utf8Encoder.encode(options.body).byteLength > maxBytes
    ) {
      return yield* callbackRejected("invalidTransport")
    }
    bodyText = options.body
  }

  const entries = yield* parseUrlEncodedString(bodyText)

  return yield* decodeCallbackEntries("form_post", entries, parsedOptions)
})

/**
 * Validates decoded {@link CallbackParams} against expected ceremony state
 * (accepting a {@link Transaction} directly).
 *
 * **Details**
 *
 * Enforces expiry (`CallbackRejected({ reason: "expired" })`), delivery
 * `responseMode`, constant-time UTF-8 `state` equality, and RFC 9207 `iss`
 * verification in exact order for both `Code` and `Error` outcomes before
 * mapping bound `access_denied` errors to `AuthorizationDenied` and all other
 * bound errors to `EndpointError({ endpoint: "authorization" })`.
 * `expected.issuer` is optional when `expected.issuerIdentification` is
 * `"unsupported"`.
 *
 * @stability unstable
 * @category callbacks
 * @since 4.2.0
 */
export const validateCallback = Effect.fnUntraced(function*(
  callback: CallbackParams,
  expected: {
    readonly state: string | Redacted.Redacted<string>
    readonly responseMode: ResponseMode
    readonly issuer?: string | undefined
    readonly issuerIdentification: IssuerIdentificationMode
    readonly expiresAt?: DateTime.Utc | undefined
    readonly clockTolerance?: Duration.Input | undefined
  }
): Effect.fn.Return<CallbackResult, OAuthError.OAuthError> {
  const callbackState = yield* decodeNonEmptySecret(
    callback.state,
    maxCallbackValueLength,
    "callback state",
    true
  )

  const expectedState = yield* decodeNonEmptySecret(
    expected.state,
    maxCallbackValueLength,
    "expected state",
    true
  )

  const issuerIdentification = yield* V.configuration(
    IssuerIdentificationSchema,
    expected.issuerIdentification,
    "Invalid issuerIdentification"
  )

  let expectedIssuer: string | undefined

  if (expected.issuer !== undefined) {
    expectedIssuer = yield* V.configuration(
      CallbackIssuer,
      expected.issuer,
      "Invalid expected issuer"
    )
  } else if (issuerIdentification !== "unsupported") {
    return yield* V.invalidArgument(
      "expected.issuer is required when issuerIdentification is \"required\" or \"optional\""
    )
  }

  let clockToleranceMillis = 0

  if (expected.clockTolerance !== undefined) {
    clockToleranceMillis = yield* V.finiteMillis("clockTolerance", expected.clockTolerance)
    if (clockToleranceMillis > maxCallbackClockToleranceMillis) {
      return yield* V.invalidArgument(
        `clockTolerance must not exceed ${maxCallbackClockToleranceMillis} milliseconds`
      )
    }
  }

  const expiresAtMillis = expected.expiresAt === undefined
    ? undefined
    : DateTime.toEpochMillis(expected.expiresAt)

  if (expiresAtMillis !== undefined && (!Number.isFinite(expiresAtMillis) || expiresAtMillis < 0)) {
    return yield* V.invalidArgument("expected.expiresAt must be a non-negative instant")
  }

  // Normative check order for BOTH Code and Error outcomes (RFC 9207 §2.1 & §2.4, RFC 9700 §4.4.2):
  // 1. Transaction expiration and transport responseMode.
  if (expiresAtMillis !== undefined) {
    const nowMillis = yield* Clock.currentTimeMillis

    if (nowMillis > expiresAtMillis + clockToleranceMillis) {
      return yield* callbackRejected("expired")
    }
  }

  if (callback.mode !== expected.responseMode) {
    return yield* callbackRejected("invalidTransport")
  }

  // 2. Constant-time UTF-8 state equality.
  if (!Mac.timingSafeEqual(utf8Encoder.encode(callbackState), utf8Encoder.encode(expectedState))) {
    return yield* callbackRejected("stateMismatch")
  }

  // 3. RFC 9207 iss verification.
  if (issuerIdentification === "required") {
    if (callback.issuer === undefined) {
      return yield* callbackRejected("missingIssuer")
    }
    if (callback.issuer !== expectedIssuer) {
      return yield* callbackRejected("issuerMismatch")
    }
  } else if (issuerIdentification === "unsupported") {
    if (callback.issuer !== undefined) {
      return yield* callbackRejected("unexpectedParameter")
    }
  } else if (callback.issuer !== undefined && callback.issuer !== expectedIssuer) {
    return yield* callbackRejected("issuerMismatch")
  }

  // 4. Outcome classification after full ceremony binding succeeded.
  if (callback.outcome._tag === "Error") {
    if (callback.outcome.code === "access_denied") {
      return yield* new OAuthError.OAuthError({
        reason: new OAuthError.AuthorizationDenied()
      })
    }

    return yield* new OAuthError.OAuthError({
      reason: new OAuthError.EndpointError({
        endpoint: "authorization",
        code: callback.outcome.code,
        ...(callback.outcome.rawCode === undefined ? {} : { rawCode: callback.outcome.rawCode })
      })
    })
  }

  const code = yield* decodeNonEmptySecret(
    callback.outcome.code,
    maxCallbackValueLength,
    "authorization code",
    true
  )

  if (!authorizationCodePattern.test(code)) {
    return yield* V.invalidArgument("Invalid authorization code")
  }

  return {
    code: Redacted.make(code),
    ...(callback.issuer === undefined ? {} : { issuer: callback.issuer }),
    ...(callback.outcome.scope === undefined ? {} : { scope: callback.outcome.scope }),
    extra: { ...callback.outcome.extra }
  }
})
