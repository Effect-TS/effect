/**
 * The `OAuthError` returned by the `effect/oauth` modules, and the reasons it
 * carries.
 *
 * **Gotchas**
 *
 * Map the error before it reaches a browser. Reasons describe what failed, but
 * never include tokens, client credentials, or the failed HTTP request.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Data from "../Data.ts"
import * as Predicate from "../Predicate.ts"

const TypeId = "~effect/oauth/OAuthError" as const

/**
 * Reason for a request that could not be sent, or a response that was not the
 * expected success or OAuth error response.
 *
 * **Details**
 *
 * `cause` is the transport or decoding failure, without the request, which
 * can carry credentials.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class RequestFailed extends Data.TaggedError("RequestFailed")<{
  readonly endpoint: "discovery" | "authorization" | "token" | "revocation" | "userinfo"
  readonly description: string
  readonly status?: number | undefined
  readonly cause?: unknown
}> {
  override get message(): string {
    return this.status === undefined
      ? `${this.endpoint}: ${this.description}`
      : `${this.endpoint} (${this.status}): ${this.description}`
  }
}

/**
 * Reason for an OAuth error response from the authorization callback or an
 * endpoint, such as `access_denied` or `invalid_grant`.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class ErrorResponse extends Data.TaggedError("ErrorResponse")<{
  readonly endpoint: "authorization" | "token" | "revocation"
  /**
   * The `error` code as the server sent it.
   */
  readonly code: string
  readonly description?: string | undefined
  readonly status?: number | undefined
}> {
  override get message(): string {
    return this.description === undefined
      ? `${this.endpoint}: ${this.code}`
      : `${this.endpoint}: ${this.code}: ${this.description}`
  }
}

/**
 * Reason for an authorization callback that does not belong to the
 * transaction or the authorization server. No token request is sent.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class CallbackRejected extends Data.TaggedError("CallbackRejected")<{
  readonly reason:
    | "invalidUrl"
    | "duplicateParameter"
    | "stateMismatch"
    | "transactionMismatch"
    | "issuerMismatch"
    | "missingIssuer"
    | "missingCode"
}> {
  override get message(): string {
    return `The authorization callback was rejected: ${this.reason}`
  }
}

/**
 * Reason for an ID token or UserInfo response that fails verification.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class VerificationFailed extends Data.TaggedError("VerificationFailed")<{
  readonly description: string
  readonly cause?: unknown
}> {
  override get message(): string {
    return this.description
  }
}

/**
 * Reason for a client authentication method that could not produce
 * credentials.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class ClientAuthFailed extends Data.TaggedError("ClientAuthFailed")<{
  readonly description: string
  readonly cause?: unknown
}> {
  override get message(): string {
    return this.description
  }
}

/**
 * Union of the reasons carried by `OAuthError`.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export type OAuthErrorReason =
  | RequestFailed
  | ErrorResponse
  | CallbackRejected
  | VerificationFailed
  | ClientAuthFailed

/**
 * Error returned by the `effect/oauth` modules.
 *
 * **Example** (Handling a denied authorization)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { OAuthError } from "effect/oauth"
 *
 * const callback = Effect.fail(
 *   new OAuthError.OAuthError({
 *     reason: new OAuthError.ErrorResponse({ endpoint: "authorization", code: "access_denied" })
 *   })
 * )
 *
 * const program = callback.pipe(
 *   Effect.catchReason("OAuthError", "ErrorResponse", (reason) => Effect.succeed(reason.code))
 * )
 *
 * await Effect.runPromise(program) // => "access_denied"
 * ```
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class OAuthError extends Data.TaggedError("OAuthError")<{
  readonly reason: OAuthErrorReason
}> {
  /**
   * Marks this value as an `OAuthError` for runtime guards.
   *
   * @since 4.2.0
   */
  readonly [TypeId] = TypeId

  /**
   * The reason's cause, when it has one.
   *
   * @since 4.2.0
   */
  override readonly cause: unknown = "cause" in this.reason ? this.reason.cause : undefined

  override get message(): string {
    return this.reason.message
  }
}

/**
 * Checks whether a value is an `OAuthError`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.0
 */
export const isOAuthError = (u: unknown): u is OAuthError => Predicate.hasProperty(u, TypeId)
