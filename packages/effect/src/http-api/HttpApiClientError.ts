/**
 * Converts transport and decode failures from an `HttpApiClient` call to
 * errors that can be serialized without exposing request or response details.
 *
 * **Details**
 *
 * `wrap` replaces `HttpClientError` and `Schema.SchemaError` with
 * `HttpApiClientError`, keeping only the failure kind and any response status.
 * Other errors pass through unchanged; their schemas must be safe to expose.
 *
 * **Example** (Wrapping transport and decode failures)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import { HttpApi, HttpApiClient, HttpApiClientError, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
 *
 * const Api = HttpApi.make("Api").add(
 *   HttpApiGroup.make("todos").add(
 *     HttpApiEndpoint.get("list", "/todos", { success: Schema.Array(Schema.String) })
 *   )
 * )
 *
 * const program = Effect.gen(function*() {
 *   const client = yield* HttpApiClient.make(Api, { baseUrl: "http://todos.internal" })
 *   // Fails with HttpApiClientError only
 *   return yield* HttpApiClientError.wrap(client.todos.list())
 * })
 * ```
 *
 * @stability unstable
 * @since 4.2.1
 */
import * as Effect from "../Effect.ts"
import * as HttpClientError from "../http/HttpClientError.ts"
import * as Schema from "../Schema.ts"

/**
 * A transport or decode failure containing only its tag, kind and optional
 * HTTP status. The encoded error contains no URL, headers, body or cause.
 *
 * **Details**
 *
 * `kind` is the `HttpClientError` reason tag or `"SchemaError"`.
 * `status` is present when the wrapped `HttpClientError` has a response.
 * The `message` getter derives the same text before and after serialization.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.1
 */
export class HttpApiClientError extends Schema.TaggedError<HttpApiClientError>()("HttpApiClientError", {
  kind: Schema.Literals(
    [
      "TransportError",
      "EncodeError",
      "InvalidUrlError",
      "UnsupportedError",
      "RedirectError",
      "StatusCodeError",
      "DecodeError",
      "EmptyBodyError",
      "SchemaError"
    ] satisfies ReadonlyArray<HttpClientError.HttpClientErrorReason["_tag"] | "SchemaError">
  ),
  status: Schema.optional(Schema.Int)
}) {
  override get message(): string {
    return this.status === undefined ? this.kind : `${this.kind} (${this.status})`
  }
}

/**
 * Replaces the `HttpClientError` and `Schema.SchemaError` failures of an
 * `HttpApiClient` call with `HttpApiClientError`, leaving every other
 * failure unchanged.
 *
 * **Gotchas**
 *
 * When an error response body fails to decode, the client combines a
 * `StatusCodeError` with the decode failure. This wrapper selects the
 * `StatusCodeError` and preserves its HTTP status.
 *
 * @stability unstable
 * @category combinators
 * @since 4.2.1
 */
export const wrap = <A, E, R>(
  self: Effect.Effect<A, E, R>
): Effect.Effect<A, Exclude<E, HttpClientError.HttpClientError | Schema.SchemaError> | HttpApiClientError, R> =>
  Effect.catch(self, (error) =>
    Effect.fail(
      HttpClientError.isHttpClientError(error)
        ? new HttpApiClientError({ kind: error.reason._tag, status: error.response?.status })
        : Schema.isSchemaError(error)
        ? new HttpApiClientError({ kind: "SchemaError" })
        : error as Exclude<E, HttpClientError.HttpClientError | Schema.SchemaError>
    ))
