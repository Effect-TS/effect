/**
 * The `OAuthError` returned by the `effect/oauth` modules, and the reasons it
 * carries.
 *
 * **Gotchas**
 *
 * Map errors to application messages before sending them to a browser.
 * Reasons can retain provider descriptions and underlying causes.
 *
 * @stability unstable
 * @since 4.3.0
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
 * Transport failures retain the underlying cause rather than the
 * `HttpClientError` wrapper, whose request can carry credentials.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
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
 * @since 4.3.0
 */
export class ErrorResponse extends Data.TaggedError("ErrorResponse")<{
  readonly endpoint: "authorization" | "token" | "revocation"
  /**
   * The `error` code as the server sent it.
   */
  readonly code: string
  readonly description?: string | undefined
  readonly status?: number | undefined
  readonly dpopNonce?: string | undefined
}> {
  override get message(): string {
    return this.description === undefined
      ? `${this.endpoint}: ${this.code}`
      : `${this.endpoint}: ${this.code}: ${this.description}`
  }
}

/**
 * Reason for a malformed callback or one that does not match the transaction
 * or authorization server. The client sends no token request.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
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
 * @since 4.3.0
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
 * Reason for a client authentication method or DPoP signer that could not
 * produce credentials or a proof.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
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
 * Reason for an operation the authorization server does not support, such as a
 * missing optional endpoint, required pushed authorization requests, or an
 * unsupported DPoP algorithm. No HTTP request is sent.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class Unsupported extends Data.TaggedError("Unsupported")<{
  readonly endpoint: "discovery" | "authorization" | "token" | "revocation" | "userinfo"
  readonly description: string
  readonly cause?: unknown
}> {
  override get message(): string {
    return `${this.endpoint}: ${this.description}`
  }
}

/**
 * Union of the reasons carried by `OAuthError`.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export type OAuthErrorReason =
  | RequestFailed
  | ErrorResponse
  | CallbackRejected
  | VerificationFailed
  | ClientAuthFailed
  | Unsupported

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
 * @since 4.3.0
 */
export class OAuthError extends Data.TaggedError("OAuthError")<{
  readonly reason: OAuthErrorReason
}> {
  /**
   * Marks this value as an `OAuthError` for runtime guards.
   *
   * @since 4.3.0
   */
  readonly [TypeId] = TypeId

  /**
   * The reason's cause, when it has one.
   *
   * @since 4.3.0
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
 * @since 4.3.0
 */
export const isOAuthError = (u: unknown): u is OAuthError => Predicate.hasProperty(u, TypeId)
