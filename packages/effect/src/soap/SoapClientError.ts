/**
 * Serializable SOAP client errors with an operation name and a
 * `Schema.TaggedError` reason.
 *
 * Faults an operation declares are not `SoapClientError`s: the client fails
 * with their decoded detail instead. A `SoapClientError` covers everything
 * else, including faults the operation does not declare.
 *
 * @stability experimental
 * @since 4.2.1
 */
import type * as Duration from "../Duration.ts"
import type * as Headers from "../http/Headers.ts"
import type * as HttpClientError from "../http/HttpClientError.ts"
import { HeadersSchema, parseRetryAfter } from "../internal/graphqlHeaders.ts"
import { hasProperty } from "../Predicate.ts"
import * as Schema from "../Schema.ts"

const TypeId = "~effect/soap/SoapClientError"

const isRetryableStatus = (status: number): boolean => status === 429 || (status >= 500 && status <= 599)

const QName = Schema.Struct({ namespace: Schema.String, localName: Schema.String })

/**
 * The request did not get a SOAP response: the connection failed, or the
 * server answered with a status and a body that is not a SOAP envelope.
 *
 * **Details**
 *
 * `status` and `headers` are present when there was a response, and `body`
 * holds up to its first 4096 characters.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class TransportError
  extends Schema.TaggedError<TransportError>("effect/soap/SoapClientError/TransportError")("TransportError", {
    description: Schema.String,
    status: Schema.optional(Schema.Int),
    headers: Schema.optional(HeadersSchema),
    body: Schema.optional(Schema.String),
    retryAfter: Schema.optional(Schema.DurationFromMillis),
    cause: Schema.optional(Schema.Defect())
  })
{
  /**
   * `true` for a network failure (no `status`), a `429` or `500`–`599`
   * status, and a `retryAfter` at any status. When retrying, wait for
   * `retryAfter` when it is set.
   *
   * @since 4.2.1
   */
  get isRetryable(): boolean {
    if (this.retryAfter !== undefined) return true
    return this.status === undefined || isRetryableStatus(this.status)
  }

  override get message(): string {
    return this.description
  }

  /**
   * Converts an `HttpClientError` into a `TransportError`, reading `status`,
   * `headers` and `Retry-After` from the response when there is one.
   *
   * @since 4.2.1
   */
  static fromHttpClientError(
    error: HttpClientError.HttpClientError,
    options?: { readonly now?: number | undefined }
  ): TransportError {
    const response = error.response
    return new TransportError({
      description: error.message,
      status: response?.status,
      headers: response?.headers,
      retryAfter: parseRetryAfter(response?.headers["retry-after"], options?.now ?? Date.now()),
      cause: error
    })
  }
}

/**
 * The input or a header block was rejected by its Schema, so nothing was
 * sent.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class EncodeError
  extends Schema.TaggedError<EncodeError>("effect/soap/SoapClientError/EncodeError")("EncodeError", {
    description: Schema.String,
    cause: Schema.optional(Schema.Defect())
  })
{
  /**
   * An `EncodeError` is never retryable.
   *
   * @since 4.2.1
   */
  get isRetryable(): boolean {
    return false
  }

  override get message(): string {
    return this.description
  }
}

/**
 * The response was not a valid SOAP envelope, or its body was rejected by
 * its Schema. A declared fault whose detail its Schema rejects is a
 * `FaultError` instead.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class DecodeError
  extends Schema.TaggedError<DecodeError>("effect/soap/SoapClientError/DecodeError")("DecodeError", {
    description: Schema.String,
    status: Schema.optional(Schema.Int),
    cause: Schema.optional(Schema.Defect())
  })
{
  /**
   * A `DecodeError` is never retryable.
   *
   * @since 4.2.1
   */
  get isRetryable(): boolean {
    return false
  }

  override get message(): string {
    return this.description
  }
}

/**
 * The server answered with a SOAP fault that the operation does not
 * declare.
 *
 * **Details**
 *
 * The fields follow `SoapEnvelope.Fault`. `kind` classifies the code for
 * both SOAP versions, mapping SOAP 1.1 `Client` to `Sender` and `Server` to
 * `Receiver`. `detail` holds the detail elements as `Xml.Element` values.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class FaultError extends Schema.TaggedError<FaultError>("effect/soap/SoapClientError/FaultError")("FaultError", {
  version: Schema.Literals(["1.1", "1.2"]),
  kind: Schema.Literals(["Sender", "Receiver", "MustUnderstand", "VersionMismatch", "DataEncodingUnknown", "Other"]),
  code: QName,
  subcodes: Schema.Array(QName),
  reason: Schema.String,
  node: Schema.optional(Schema.String),
  role: Schema.optional(Schema.String),
  detail: Schema.Array(Schema.Unknown),
  status: Schema.optional(Schema.Int)
}) {
  /**
   * A fault is not retried automatically: whether a `Receiver` fault is
   * transient depends on the service.
   *
   * @since 4.2.1
   */
  get isRetryable(): boolean {
    return false
  }

  override get message(): string {
    return `${this.kind} fault ${this.code.localName}: ${this.reason}`
  }
}

/**
 * The response has header blocks that must be understood but that the
 * operation and its middleware do not handle, so its body was not used.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class MustUnderstandError
  extends Schema.TaggedError<MustUnderstandError>("effect/soap/SoapClientError/MustUnderstandError")(
    "MustUnderstandError",
    { headers: Schema.Array(QName) }
  )
{
  /**
   * A `MustUnderstandError` is never retryable.
   *
   * @since 4.2.1
   */
  get isRetryable(): boolean {
    return false
  }

  override get message(): string {
    return `header blocks not understood: ${
      this.headers.map((name) => `{${name.namespace}}${name.localName}`).join(", ")
    }`
  }
}

/**
 * Any reason a `SoapClientError` carries.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export type Reason = TransportError | EncodeError | DecodeError | FaultError | MustUnderstandError

/**
 * The error every `SoapClient` method fails with, apart from the faults its
 * operation declares. It names the operation and carries one of the five
 * reasons; `cause` is the reason itself.
 *
 * **Example** (Retrying only what is retryable)
 *
 * ```ts import.meta.vitest
 * import { SoapClientError } from "effect/soap"
 *
 * const error = new SoapClientError.SoapClientError({
 *   operation: "GetOrders",
 *   reason: new SoapClientError.TransportError({ description: "503 Service Unavailable", status: 503 })
 * })
 *
 * error.isRetryable // => true
 * error.message // => "GetOrders: TransportError: 503 Service Unavailable"
 * ```
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class SoapClientError extends Schema.TaggedError<SoapClientError>(TypeId)("SoapClientError", {
  operation: Schema.String,
  reason: Schema.Union([TransportError, EncodeError, DecodeError, FaultError, MustUnderstandError])
}) {
  /**
   * Marks this value as a SOAP client error for runtime guards.
   *
   * @stability experimental
   * @since 4.2.1
   */
  readonly [TypeId] = TypeId

  /**
   * The reason, exposed as the error's cause.
   *
   * @since 4.2.1
   */
  override readonly cause = this.reason

  /**
   * Delegates to the reason's `isRetryable`.
   *
   * @since 4.2.1
   */
  get isRetryable(): boolean {
    return this.reason.isRetryable
  }

  /**
   * The `Retry-After` hint of a `TransportError` reason, if any.
   *
   * @since 4.2.1
   */
  get retryAfter(): Duration.Duration | undefined {
    return this.reason._tag === "TransportError" ? this.reason.retryAfter : undefined
  }

  /**
   * The HTTP status of the response, if the reason has one.
   *
   * @since 4.2.1
   */
  get status(): number | undefined {
    return "status" in this.reason ? this.reason.status : undefined
  }

  /**
   * The response headers of a `TransportError` reason, if any.
   *
   * @since 4.2.1
   */
  get headers(): Headers.Headers | undefined {
    return this.reason._tag === "TransportError" ? this.reason.headers : undefined
  }

  override get message(): string {
    return `${this.operation}: ${this.reason._tag}: ${this.reason.message}`
  }
}

/**
 * Tests whether a value is a {@link SoapClientError}.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.1
 */
export const isSoapClientError = (u: unknown): u is SoapClientError => hasProperty(u, TypeId)
