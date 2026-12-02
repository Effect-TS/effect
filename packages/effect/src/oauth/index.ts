/**
 * Unstable OAuth 2.1 and OpenID Connect relying-party clients, built on
 * `effect/http`, `effect/crypto`, and `effect/jose`.
 *
 * `OAuth` provides the client service for authorization requests with PKCE,
 * callbacks, token requests, and revocation. `Oidc` extends it with ID token
 * verification and UserInfo. `ClientAuth` authenticates the client to the
 * token and revocation endpoints, `Dpop` signs RFC 9449 proof-of-possession
 * headers, and every failure is an `OAuthError`.
 *
 * @stability unstable
 * @since 4.2.0
 */

// @barrel

/**
 * @stability unstable
 * @since 4.2.0
 */
export * as ClientAuth from "./ClientAuth.ts"

/**
 * @stability unstable
 * @since 4.2.0
 */
export * as Dpop from "./Dpop.ts"

/**
 * @stability unstable
 * @since 4.2.0
 */
export * as OAuth from "./OAuth.ts"

/**
 * @stability unstable
 * @since 4.2.0
 */
export * as OAuthError from "./OAuthError.ts"

/**
 * @stability unstable
 * @since 4.2.0
 */
export * as Oidc from "./Oidc.ts"
