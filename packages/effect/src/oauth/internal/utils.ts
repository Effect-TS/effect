import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as HttpClient from "../../http/HttpClient.ts"
import type * as HttpClientError from "../../http/HttpClientError.ts"
import * as Predicate from "../../Predicate.ts"
import * as OAuthError from "../OAuthError.ts"

/**
 * Disables automatic redirect following so credentials and proofs are not
 * forwarded to redirect targets.
 *
 * @internal
 */
export const noRedirect = Effect.provideService(HttpClient.FollowRedirectsEnabled, false)

/** @internal */
export const fail = (reason: OAuthError.OAuthErrorReason): Effect.Effect<never, OAuthError.OAuthError> =>
  Effect.fail(new OAuthError.OAuthError({ reason }))

/** @internal */
export const requestFailed = (
  endpoint: OAuthError.RequestFailed["endpoint"],
  description: string,
  status?: number,
  cause?: unknown
) => fail(new OAuthError.RequestFailed({ endpoint, description, status, cause }))

/** @internal */
export const unsupported = (
  endpoint: OAuthError.Unsupported["endpoint"],
  description: string,
  cause?: unknown
) => fail(new OAuthError.Unsupported({ endpoint, description, cause }))

/** @internal */
export const verificationFailed = (description: string, cause?: unknown) =>
  fail(new OAuthError.VerificationFailed({ description, cause }))

/**
 * Keeps the message and the reason's cause, but not the `HttpClientError`,
 * whose request can carry credentials.
 *
 * @internal
 */
export const httpFailure =
  (endpoint: OAuthError.RequestFailed["endpoint"]) => (error: HttpClientError.HttpClientError) =>
    new OAuthError.OAuthError({
      reason: new OAuthError.RequestFailed({
        endpoint,
        description: error.message,
        cause: "cause" in error.reason ? error.reason.cause : undefined
      })
    })

/** @internal */
export const isRecord = (u: unknown): u is Readonly<Record<string, unknown>> => Predicate.isObject(u)

/** @internal */
export const optionalString = (u: unknown): u is string | undefined => u === undefined || typeof u === "string"

/** @internal */
export const readJson = (response: { readonly json: Effect.Effect<unknown, unknown> }): Effect.Effect<unknown> =>
  Effect.orElseSucceed(response.json, () => undefined)

const encoder = new TextEncoder()

/** @internal */
export const utf8 = (value: string): Uint8Array => encoder.encode(value)

/** @internal */
export const matchesIssuer = (
  isIssuer: ((issuer: string) => boolean) | undefined,
  expected: string,
  issuer: string
): boolean => isIssuer === undefined ? issuer === expected : isIssuer(issuer)

/**
 * Caches a success forever and lets the next call retry a failure.
 *
 * @internal
 */
export const cacheSuccess = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<Effect.Effect<A, E, R>> =>
  Effect.cachedWithTTL(effect, (exit) => Exit.isSuccess(exit) ? Duration.infinity : Duration.zero)

/** @internal */
export const reservedParameter = (
  parameters: ReadonlyArray<readonly [string, unknown]>,
  reserved: ReadonlyArray<string>
): string | undefined => parameters.find(([key]) => reserved.includes(key))?.[0]

const isLoopback = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"

/** @internal */
export const parseEndpoint = (value: unknown): URL | undefined => {
  if (typeof value !== "string") return undefined
  try {
    const url = new URL(value)
    return url.username === "" && url.password === "" &&
        (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname)))
      ? url
      : undefined
  } catch {
    return undefined
  }
}

// RFC 9449 section 8: `1*NQCHAR`, capped to a reasonable header length.
const dpopNoncePattern = /^[\x21\x23-\x5B\x5D-\x7E]{1,512}$/

/** @internal */
export const isValidDpopNonce = (value: string): boolean => dpopNoncePattern.test(value)

/** @internal */
export const dpopNonce = (headers: Readonly<Record<string, string | undefined>>): string | undefined => {
  const value = headers["dpop-nonce"]
  return value !== undefined && isValidDpopNonce(value) ? value : undefined
}

const challengeTokenPattern =
  /([!#$%&'*+\-.^_`|~0-9A-Za-z]+)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|([!#$%&'*+\-.^_`|~0-9A-Za-z]+)))?/g

/** @internal */
export const hasDpopNonceChallenge = (header: string | undefined): boolean => {
  if (header === undefined) return false
  let scheme = ""
  for (const [, name, quoted, unquoted] of header.matchAll(challengeTokenPattern)) {
    if (quoted === undefined && unquoted === undefined) {
      scheme = name.toLowerCase()
    } else if (scheme === "dpop" && name.toLowerCase() === "error") {
      const value = quoted !== undefined ? quoted.replace(/\\(.)/g, "$1") : unquoted
      if (value === "use_dpop_nonce") return true
    }
  }
  return false
}

/** @internal */
export const nonceCache = (limit = 64) => {
  const entries = new Map<string, string>()
  return {
    get: (thumbprint: string): string | undefined => entries.get(thumbprint),
    set: (thumbprint: string, nonce: string): void => {
      entries.delete(thumbprint)
      entries.set(thumbprint, nonce)
      if (entries.size > limit) {
        const oldest = entries.keys().next().value
        if (oldest !== undefined) entries.delete(oldest)
      }
    }
  }
}
