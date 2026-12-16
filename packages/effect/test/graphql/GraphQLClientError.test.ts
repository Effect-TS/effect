import { describe, it } from "@effect/vitest"
import { Duration, Effect, Schema } from "effect"
import { GraphQLClientError, GraphQLError, ResponseError, TransportError } from "effect/graphql/GraphQLClientError"
import * as Headers from "effect/http/Headers"
import { Assert } from "effect/testing"

describe("GraphQLClientError", () => {
  it("decoding a GitHub error preserves its top-level type", () => {
    const error = {
      type: "NOT_FOUND",
      path: ["repository"],
      locations: [{ line: 1, column: 3 }],
      message: "Could not resolve to a Repository with the name 'Effect-TS/missing'."
    }
    Assert.equals(Schema.decodeUnknownSync(GraphQLError)(error), error)
  })

  it.effect("round trips both error headers as JSON records, encoding retryAfter as milliseconds", () =>
    Effect.gen(function*() {
      const headers = Headers.fromInput({ "X-RateLimit-Remaining": "0" })
      for (
        const reason of [
          new TransportError({ description: "503", status: 503, retryAfter: Duration.seconds(30), headers }),
          new ResponseError({ errors: [{ message: "Rate limited" }], status: 200, headers })
        ]
      ) {
        const error = new GraphQLClientError({ operation: "Viewer", reason })
        const encoded = yield* Schema.encodeEffect(GraphQLClientError)(error)
        if (encoded.reason._tag !== "TransportError" && encoded.reason._tag !== "ResponseError") {
          Assert.fail("Expected an encoded transport or response error")
        }
        Assert.equals(encoded.reason.headers, { "x-ratelimit-remaining": "0" })
        const decoded = yield* Schema.decodeUnknownEffect(GraphQLClientError)(JSON.parse(JSON.stringify(encoded)))
        Assert.strictEquals(decoded.reason._tag, reason._tag)
        if (decoded.reason._tag !== "TransportError" && decoded.reason._tag !== "ResponseError") {
          Assert.fail("Expected a decoded transport or response error")
        }
        Assert.isTrue(Headers.isHeaders(decoded.reason.headers))
        Assert.equals(decoded.reason.headers, headers)
        if (reason._tag === "TransportError") {
          Assert.strictEquals((encoded.reason as { retryAfter?: number }).retryAfter, 30_000)
          Assert.equals(decoded.retryAfter, Duration.seconds(30))
        }
      }
    }))

  it("TransportError is retryable for 429, 5xx and non-fatal close codes", () => {
    const transport = (fields: { status?: number; closeCode?: number }) =>
      new TransportError({ description: "transport", ...fields }).isRetryable
    Assert.isTrue(transport({ status: 429 }))
    Assert.isTrue(transport({ status: 503 }))
    Assert.isFalse(transport({ status: 400 }))
    Assert.isFalse(transport({ status: 600 }))
    Assert.isTrue(transport({ closeCode: 1006 }))
    Assert.isFalse(transport({ closeCode: 4401 }))
    Assert.isFalse(transport({ closeCode: 4500 }))
    Assert.isFalse(transport({ closeCode: 1011 }))
  })

  it("a Retry-After that is neither whole seconds nor an HTTP date is ignored", () => {
    for (const retryAfter of ["1.5", "-1"]) {
      const reason = new ResponseError({
        errors: [{ message: "Bad request" }],
        status: 400,
        headers: Headers.fromInput({ "retry-after": retryAfter })
      })
      Assert.isUndefined(reason.retryAfter, retryAfter)
      Assert.isFalse(reason.isRetryable, retryAfter)
    }
  })

  it("a 403 with Retry-After is retryable, and its status and headers are on the error", () => {
    const headers = Headers.fromInput({ "retry-after": "30" })
    for (
      const reason of [
        new ResponseError({ errors: [{ message: "Rate limited" }], status: 403, headers }),
        new TransportError({ description: "403", status: 403, headers, retryAfter: Duration.seconds(30) })
      ]
    ) {
      const error = new GraphQLClientError({ operation: "Viewer", reason })
      Assert.isTrue(error.isRetryable)
      Assert.strictEquals(error.status, 403)
      Assert.equals(error.headers, headers)
    }
  })
})
