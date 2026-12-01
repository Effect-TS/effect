/**
 * OAuth 2.1 token grants, raw private receipts, and token-set parsing.
 *
 * Typed constructors ({@link authorizationCode}, {@link fromTransaction},
 * {@link refreshToken}, {@link clientCredentials}) build redacted grants.
 * {@link make} constructs custom form grants while reserving `grant_type`
 * and client-authentication parameters. {@link parseTokens} projects a
 * validated {@link TokenReceipt} into a {@link TokenSet} after any
 * provider-specific raw receipt inspection.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Effect from "../Effect.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as InternalGrant from "./internal/grant.ts"
import * as Transport from "./internal/transport.ts"
import * as V from "./internal/validation.ts"
import * as OAuthError from "./OAuthError.ts"

const TypeId = InternalGrant.TypeId

/**
 * Schema for an uninterpreted private token-endpoint receipt.
 *
 * **Details**
 *
 * `body` uses `{ disallowJsonEncode: true }` so `Schema.toCodecJson` rejects
 * accidental plaintext serialization; use {@link TokenReceiptFromJson} for
 * encrypted receipt persistence (for example `Jwt.encrypt`).
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const TokenReceipt: Schema.Struct<{
  readonly status: Schema.Int
  readonly contentType: Schema.NullOr<Schema.String>
  readonly body: Schema.Redacted<Schema.$Record<Schema.String, Schema.Codec<Schema.Json>>>
}> = Schema.Struct({
  status: V.integer(100, 599),
  contentType: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  body: Schema.Redacted(V.JsonObject, { disallowJsonEncode: true })
})

/**
 * An uninterpreted private token-endpoint receipt.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type TokenReceipt = typeof TokenReceipt.Type

/**
 * Explicit storage codec for {@link TokenReceipt} using
 * `Schema.RedactedFromValue`. Use only when sealing receipts with
 * authenticated encryption (such as `Jwt.encrypt`).
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const TokenReceiptFromJson: Schema.Struct<{
  readonly status: Schema.Int
  readonly contentType: Schema.NullOr<Schema.String>
  readonly body: Schema.RedactedFromValue<Schema.$Record<Schema.String, Schema.Codec<Schema.Json>>>
}> = Schema.Struct({
  status: V.integer(100, 599),
  contentType: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  body: Schema.RedactedFromValue(V.JsonObject)
})

/**
 * Schema for a parsed OAuth 2.1 token response.
 *
 * **Details**
 *
 * `tokenType` is normalized to lowercase (for example `"bearer"` or `"dpop"`).
 * {@link parseTokens} restricts accepted token types to `"bearer"` by default.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const TokenSet: Schema.Struct<{
  readonly tokenType: Schema.String
  readonly accessToken: Schema.RedactedFromValue<Schema.String>
  readonly refreshToken: Schema.optionalKey<Schema.RedactedFromValue<Schema.String>>
  readonly idToken: Schema.optionalKey<Schema.RedactedFromValue<Schema.String>>
  readonly expiresIn: Schema.optionalKey<Schema.Finite>
  readonly scope: Schema.optionalKey<Schema.String>
}> = Schema.Struct({
  tokenType: V.text(64),
  accessToken: Schema.RedactedFromValue(V.text(16384)),
  refreshToken: Schema.optionalKey(Schema.RedactedFromValue(V.text(16384))),
  idToken: Schema.optionalKey(Schema.RedactedFromValue(V.text(65536))),
  expiresIn: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  scope: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16447)))
})

/**
 * A parsed OAuth 2.1 token set with credentials kept in `Redacted`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type TokenSet = typeof TokenSet.Type

/**
 * A token-endpoint grant carrying `grantType`, ordered form `parameters`
 * (preserving repeated keys such as `resource`), and optional registration
 * bindings (`issuer`, `clientId`).
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Grant {
  readonly [TypeId]: typeof TypeId
  readonly grantType: string
  readonly parameters: ReadonlyArray<readonly [string, string | Redacted.Redacted<string>]>
  readonly issuer?: string | undefined
  readonly clientId?: string | undefined
}

const ExpiresIn = Schema.Union([
  Schema.Finite,
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u)).pipe(
    Schema.decodeTo(Schema.FiniteFromString)
  )
]).check(Schema.isGreaterThanOrEqualTo(0))

const RawToken = Schema.Struct({
  access_token: V.text(16384),
  token_type: V.text(64),
  refresh_token: Schema.optionalKey(Schema.NullOr(V.text(16384))),
  id_token: Schema.optionalKey(V.text(65536)),
  expires_in: Schema.optionalKey(ExpiresIn),
  scope: Schema.optionalKey(
    Schema.Union([
      Schema.String.check(Schema.isMaxLength(16447)),
      Schema.Array(Schema.String.check(Schema.isMaxLength(1024))).check(Schema.isMaxLength(128))
    ])
  )
})

const Terminal = Schema.Struct({
  error: V.text(128),
  error_description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
  error_uri: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048)))
})

const successFields = [
  "access_token",
  "refresh_token",
  "id_token",
  "token_type",
  "scope",
  "expires_in",
  "refresh_expires_in",
  "refresh_token_expires_in"
]

const invalidResponse = (status: number, description: string): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.InvalidResponse({ endpoint: "token", status, description })
  })

const toRedacted = (value: string | Redacted.Redacted<string>): Redacted.Redacted<string> =>
  Redacted.isRedacted(value) ? value : Redacted.make(value)

const appendExtrasAndResources = (
  entries: Array<readonly [string, string | Redacted.Redacted<string>]>,
  parameters: Readonly<Record<string, string>> | undefined,
  resources: ReadonlyArray<string> | undefined
): void => {
  if (parameters !== undefined) {
    for (const [key, value] of Object.entries(parameters)) {
      entries.push([key, value])
    }
  }
  if (resources !== undefined) {
    for (const resource of resources) {
      entries.push(["resource", resource])
    }
  }
}

/**
 * Constructs a custom form-encoded token grant.
 *
 * **Details**
 *
 * Raw grants reject `grant_type` and client-authentication keys (`client_id`,
 * `client_secret`, `client_assertion`, `client_assertion_type`), preserve
 * repeated parameter keys, and are bounded by the final encoded token request
 * body limit (`<= 131,072` UTF-8 bytes including client authentication fields).
 * For `"authorization_code"` and `"refresh_token"` raw grants, parameters
 * listed ahead of the first `"code"` or `"refresh_token"` entry serialize
 * before `grant_type` (matching {@link authorizationCode} and
 * {@link refreshToken}); all other raw grants serialize `grant_type` first.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const make = (
  grantType: string,
  parameters: ReadonlyArray<readonly [string, string | Redacted.Redacted<string>]>
): Grant => ({
  [TypeId]: TypeId,
  grantType,
  parameters: parameters.map(([k, v]) => [k, v] as const)
})

/**
 * Parses a validated {@link TokenReceipt} into a {@link TokenSet}.
 *
 * **Details**
 *
 * Inspect provider-specific receipt extensions before calling `parseTokens`.
 * `token_type` comparison is case-insensitive and defaults to accepting only
 * `"bearer"`; pass `options.expectedTokenType` (for example `"dpop"` or
 * `["bearer", "dpop"]`) to accept other token types. `expires_in` accepts
 * finite non-negative numbers and decimal strings without whitespace or
 * exponent syntax. A JSON `null` `refresh_token` is omitted, and an array
 * `scope` is joined with spaces.
 *
 * **Example** (Parsing a raw token receipt)
 *
 * ```ts import.meta.vitest
 * import { Effect, Redacted } from "effect"
 * import { Grant } from "effect/oauth"
 *
 * const tokens = await Effect.runPromise(
 *   Grant.parseTokens({
 *     status: 200,
 *     contentType: "application/json",
 *     body: Redacted.make({
 *       access_token: "token-123",
 *       token_type: "Bearer",
 *       expires_in: 3600
 *     })
 *   })
 * )
 * tokens.tokenType // => "bearer"
 * tokens.expiresIn // => 3600
 * ```
 *
 * @stability unstable
 * @category parsing
 * @since 4.2.0
 */
export const parseTokens = Effect.fnUntraced(function*(
  input: TokenReceipt,
  options?: {
    readonly expectedTokenType?: string | ReadonlyArray<string> | undefined
  }
): Effect.fn.Return<TokenSet, OAuthError.OAuthError> {
  const receipt = yield* V.decode(
    TokenReceipt,
    input,
    () => V.invalidArgument("Invalid OAuth token receipt")
  )

  const expectedTokenTypes = options?.expectedTokenType === undefined
    ? ["bearer"]
    : typeof options.expectedTokenType === "string"
    ? [options.expectedTokenType.toLowerCase()]
    : options.expectedTokenType.map((entry) => entry.toLowerCase())

  if (expectedTokenTypes.length === 0 || expectedTokenTypes.some((entry) => entry.length === 0)) {
    return yield* V.invalidArgument("expectedTokenType must contain non-empty token type names")
  }

  if (!Transport.isJson(receipt.contentType)) {
    return yield* invalidResponse(receipt.status, "Expected application/json token receipt")
  }

  const raw = yield* V.reveal(
    receipt.body,
    () => V.invalidArgument("Token receipt body is unavailable")
  )

  if (Object.hasOwn(raw, "error")) {
    if (successFields.some((key) => Object.hasOwn(raw, key))) {
      return yield* invalidResponse(
        receipt.status,
        "Token error response must not include token fields"
      )
    }

    const terminal = yield* V.decode(
      Terminal,
      raw,
      () => invalidResponse(receipt.status, "Invalid OAuth token error payload")
    )

    if (receipt.status >= 400 && receipt.status < 500) {
      return yield* new OAuthError.OAuthError({
        reason: new OAuthError.EndpointError({
          endpoint: "token",
          status: receipt.status,
          ...V.normalizeOAuthErrorCode(terminal.error)
        })
      })
    }

    return yield* invalidResponse(
      receipt.status,
      "Token error payload returned with non-4xx HTTP status"
    )
  }

  if (
    receipt.status !== 200 ||
    Object.hasOwn(raw, "error_description") ||
    Object.hasOwn(raw, "error_uri")
  ) {
    return yield* invalidResponse(receipt.status, "Unexpected OAuth token response")
  }

  const value = yield* V.decode(
    RawToken,
    raw,
    () => invalidResponse(receipt.status, "Invalid OAuth token response payload")
  )

  const normalizedTokenType = value.token_type.toLowerCase()

  if (!expectedTokenTypes.includes(normalizedTokenType)) {
    return yield* invalidResponse(receipt.status, `Unexpected token_type: ${value.token_type}`)
  }

  const scope: string | undefined = typeof value.scope === "string"
    ? value.scope
    : value.scope === undefined
    ? undefined
    : value.scope.join(" ")

  if (scope !== undefined && scope.length > 16447) {
    return yield* invalidResponse(receipt.status, "Token scope exceeds maximum length")
  }

  return {
    tokenType: normalizedTokenType,
    accessToken: Redacted.make(value.access_token),
    ...(value.refresh_token === undefined || value.refresh_token === null
      ? {}
      : { refreshToken: Redacted.make(value.refresh_token) }),
    ...(value.id_token === undefined ? {} : { idToken: Redacted.make(value.id_token) }),
    ...(value.expires_in === undefined ? {} : { expiresIn: value.expires_in }),
    ...(scope === undefined ? {} : { scope })
  }
})

/**
 * Constructs an `authorization_code` grant. `redirectUri` is optional for
 * providers (such as Strava) that omit `redirect_uri` on token exchange; prefer
 * {@link fromTransaction} when redeeming a stored `OAuth.Transaction`.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const authorizationCode = (options: {
  readonly code: string | Redacted.Redacted<string>
  readonly redirectUri?: string | undefined
  readonly pkceVerifier?: string | Redacted.Redacted<string> | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}): Grant => {
  const entries: Array<readonly [string, string | Redacted.Redacted<string>]> = []

  appendExtrasAndResources(entries, options.parameters, options.resources)
  entries.push(["code", toRedacted(options.code)])
  if (options.pkceVerifier !== undefined) {
    entries.push(["code_verifier", toRedacted(options.pkceVerifier)])
  }
  if (options.redirectUri !== undefined) {
    entries.push(["redirect_uri", options.redirectUri])
  }

  return {
    [TypeId]: TypeId,
    grantType: "authorization_code",
    parameters: entries
  }
}

/**
 * Constructs an `authorization_code` grant bound to a stored transaction's
 * optional `issuer`, `clientId`, `redirectUri`, optional `pkceVerifier`, and
 * optional `resources`. Token exchange verifies `issuer` (when present) and
 * `clientId` before sending the code.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const fromTransaction = (
  code: string | Redacted.Redacted<string>,
  transaction: {
    readonly issuer?: string | undefined
    readonly clientId: string
    readonly redirectUri: string
    readonly pkceVerifier?: Redacted.Redacted<string> | undefined
    readonly resources?: ReadonlyArray<string> | undefined
  },
  options?: { readonly parameters?: Readonly<Record<string, string>> | undefined }
): Grant => {
  const entries: Array<readonly [string, string | Redacted.Redacted<string>]> = []

  appendExtrasAndResources(entries, options?.parameters, transaction.resources)
  entries.push(["code", toRedacted(code)])
  if (transaction.pkceVerifier !== undefined) {
    entries.push(["code_verifier", toRedacted(transaction.pkceVerifier)])
  }
  entries.push(["redirect_uri", transaction.redirectUri])

  return {
    [TypeId]: TypeId,
    grantType: "authorization_code",
    parameters: entries,
    ...(transaction.issuer === undefined ? {} : { issuer: transaction.issuer }),
    clientId: transaction.clientId
  }
}

/**
 * Constructs a `refresh_token` grant with optional narrowed `scopes`,
 * `resources`, and extra `parameters`.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const refreshToken = (options: {
  readonly refreshToken: string | Redacted.Redacted<string>
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}): Grant => {
  const entries: Array<readonly [string, string | Redacted.Redacted<string>]> = []

  appendExtrasAndResources(entries, options.parameters, options.resources)
  entries.push(["refresh_token", toRedacted(options.refreshToken)])
  if (options.scopes !== undefined && options.scopes.length > 0) {
    entries.push(["scope", options.scopes.join(" ")])
  }

  return {
    [TypeId]: TypeId,
    grantType: "refresh_token",
    parameters: entries
  }
}

/**
 * Constructs a `client_credentials` grant with optional `scopes`, `resources`,
 * and extra `parameters`.
 *
 * **Details**
 *
 * Token exchange rejects `client_credentials` when authenticated with
 * `ClientAuth.none` unless `allowUnauthenticatedClientCredentials: true` is
 * configured for mutual-TLS transports (RFC 6749 §4.4).
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const clientCredentials = (options?: {
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly resources?: ReadonlyArray<string> | undefined
  readonly parameters?: Readonly<Record<string, string>> | undefined
}): Grant => {
  const entries: Array<readonly [string, string | Redacted.Redacted<string>]> = []

  appendExtrasAndResources(entries, options?.parameters, options?.resources)
  if (options?.scopes !== undefined && options.scopes.length > 0) {
    entries.push(["scope", options.scopes.join(" ")])
  }

  return {
    [TypeId]: TypeId,
    grantType: "client_credentials",
    parameters: entries
  }
}
