/**
 * Client authentication for requests to the token and revocation endpoints.
 *
 * A {@link ClientAuth} is a function from the request to the headers and form
 * parameters that authenticate the client. Write one to support a method that
 * is not built in.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Clock from "../Clock.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Base64 from "../encoding/Base64.ts"
import * as Base64Url from "../encoding/Base64Url.ts"
import { unwrap } from "../http/internal/urlParams.ts"
import type * as Jwk from "../jose/Jwk.ts"
import type * as Jws from "../jose/Jws.ts"
import * as Jwt from "../jose/Jwt.ts"
import * as Redacted from "../Redacted.ts"
import * as OAuthError from "./OAuthError.ts"

/**
 * The request a client authentication method is applied to.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Request {
  readonly clientId: string
  readonly issuer: string
  readonly endpoint: string
}

/**
 * Headers and form parameters added to the request.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Credentials {
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly params?: Readonly<Record<string, string | Redacted.Redacted<string>>> | undefined
}

/**
 * A client authentication method.
 *
 * **Example** (Sending a custom header)
 *
 * ```ts
 * import { Effect } from "effect"
 * import type { ClientAuth } from "effect/oauth"
 *
 * const apiKey = (key: string): ClientAuth.ClientAuth => (request) =>
 *   Effect.succeed({ headers: { "x-api-key": key }, params: { client_id: request.clientId } })
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type ClientAuth<R = never> = (request: Request) => Effect.Effect<Credentials, OAuthError.OAuthError, R>

// RFC 6749 section 2.3.1: form-encode each part before joining them.
const formEncode = (value: string): string => new URLSearchParams([["", value]]).toString().slice(1)

/**
 * Sends only `client_id`, for public clients.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const none: ClientAuth = (request) => Effect.succeed({ params: { client_id: request.clientId } })

/**
 * `client_secret_basic`: sends the client ID and secret in an HTTP Basic
 * `Authorization` header.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const secretBasic = (secret: string | Redacted.Redacted<string>): ClientAuth => (request) =>
  Effect.sync(() => ({
    headers: {
      authorization: `Basic ${Base64.encode(`${formEncode(request.clientId)}:${formEncode(unwrap(secret))}`)}`
    }
  }))

/**
 * `client_secret_post`: sends the client ID and secret as form parameters.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const secretPost = (secret: string | Redacted.Redacted<string>): ClientAuth => (request) =>
  Effect.succeed({
    params: { client_id: request.clientId, client_secret: Redacted.isRedacted(secret) ? secret : Redacted.make(secret) }
  })

/**
 * Signs a JWT client assertion: `private_key_jwt` with a private key, or
 * `client_secret_jwt` with an HMAC key.
 *
 * **Details**
 *
 * The assertion's `iss` and `sub` are the client ID and its `aud` defaults
 * to the issuer. It expires after `lifetime`, 60 seconds by default, and
 * carries a random `jti`.
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const jwt = <K extends Jwk.SigningKey>(key: K, options?: {
  readonly audience?: string | undefined
  readonly lifetime?: Duration.Input | undefined
  readonly header?: Jws.Header | undefined
}): ClientAuth<Jws.KeyRequirements<K> | SecureRandom.SecureRandom> =>
(request) =>
  Effect.gen(function*() {
    const jti = Base64Url.encode(yield* SecureRandom.SecureRandom.use((random) => random.randomBytes(16)))
    const now = yield* Clock.currentTimeMillis
    const iat = Math.floor(now / 1000)
    const assertion = yield* Jwt.sign(
      Jwt.RegisteredClaims,
      {
        iss: request.clientId,
        sub: request.clientId,
        aud: options?.audience ?? request.issuer,
        jti,
        iat,
        exp: iat + Math.ceil(Duration.toSeconds(options?.lifetime ?? "60 seconds"))
      },
      key,
      options?.header
    )
    return {
      params: {
        client_id: request.clientId,
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: assertion
      }
    }
  }).pipe(Effect.mapError((cause) =>
    new OAuthError.OAuthError({
      reason: new OAuthError.ClientAuthFailed({ description: "Could not sign the client assertion", cause })
    })
  ))
