/**
 * A public form of the transport and decode failures of a generated
 * `HttpApiClient` call.
 *
 * An `HttpApiClient` method fails with the endpoint's declared errors, plus
 * `HttpClientError` and `Schema.SchemaError`. Those two carry the request,
 * the response and the received body, so they can't be sent to a browser or
 * rebuilt in one. `wrap` replaces them with `HttpApiClientError`, which keeps
 * only the failure's kind and the response status, and leaves every other
 * error as it is.
 *
 * **Example** (Exposing a client call's failures safely)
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
 * A failed `HttpApiClient` call that has no declared error: a transport,
 * request or response failure (`kind` is the `HttpClientError` reason), or
 * a success or error body that didn't decode (`kind` is `"SchemaError"`).
 *
 * **Details**
 *
 * `status` is the response status when there was a response. It holds
 * nothing else, so its encoded form is safe to send to a browser, and
 * `message` is the same on the server and in the browser.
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
 * An error status whose body doesn't decode fails the call with both an
 * `HttpClientError` and a `SchemaError`. The result fails with one
 * `HttpApiClientError`, of kind `"StatusCodeError"` with the status.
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
