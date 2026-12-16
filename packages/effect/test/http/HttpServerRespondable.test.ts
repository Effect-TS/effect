import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { HttpServerRespondable, HttpServerResponse } from "effect/http"
import { Assert } from "effect/testing"

describe("HttpServerRespondable", () => {
  it.effect("maps SchemaError to a 400 response", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Schema.decodeUnknownEffect(Schema.String)(123))
      Assert.isTrue(Schema.isSchemaError(error))
      const fallback = HttpServerResponse.empty({ status: 500 })
      const response = yield* HttpServerRespondable.toResponseOrElse(error, fallback)
      Assert.strictEquals(response.status, 400)
    }))

  it.effect("falls back for other errors", () =>
    Effect.gen(function*() {
      const fallback = HttpServerResponse.empty({ status: 500 })
      const response = yield* HttpServerRespondable.toResponseOrElse(new Error("boom"), fallback)
      Assert.strictEquals(response, fallback)
    }))
})
