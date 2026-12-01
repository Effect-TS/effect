import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import type * as HttpClientError from "../../http/HttpClientError.ts"
import * as Predicate from "../../Predicate.ts"
import * as OAuthError from "../OAuthError.ts"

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

/**
 * Checks an issuer with `isIssuer` when it is given, and against `expected`
 * otherwise.
 *
 * @internal
 */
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

/**
 * Returns the first parameter in `parameters` whose name is in `reserved`.
 *
 * @internal
 */
export const reservedParameter = (
  parameters: ReadonlyArray<readonly [string, unknown]>,
  reserved: ReadonlyArray<string>
): string | undefined => parameters.find(([key]) => reserved.includes(key))?.[0]
