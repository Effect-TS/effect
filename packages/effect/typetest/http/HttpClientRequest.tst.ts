import { type Effect, Schema } from "effect"
import { type HttpBody, HttpClientRequest } from "effect/http"
import { describe, expect, it } from "tstyche"

declare const request: HttpClientRequest.HttpClientRequest
declare const anyBody: any

type Result = Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError>

const options = { contentType: "application/ld+json" }
const schemaBody = HttpClientRequest.schemaBodyJson(Schema.Unknown)

describe("HttpClientRequest JSON bodies", () => {
  it("resolves data-first calls for bodies that could be mistaken for options", () => {
    expect(HttpClientRequest.bodyJsonUnsafe(request, "text")).type.toBe<HttpClientRequest.HttpClientRequest>()
    expect(HttpClientRequest.bodyJsonUnsafe(request, {})).type.toBe<HttpClientRequest.HttpClientRequest>()
    expect(HttpClientRequest.bodyJsonUnsafe(request, undefined)).type.toBe<HttpClientRequest.HttpClientRequest>()
    expect(HttpClientRequest.bodyJsonUnsafe(request, options)).type.toBe<HttpClientRequest.HttpClientRequest>()
    expect(HttpClientRequest.bodyJson(request, options)).type.toBe<Result>()
    expect(schemaBody(request, options)).type.toBe<Result>()
  })

  it("resolves data-last calls with options for any bodies", () => {
    expect(HttpClientRequest.bodyJsonUnsafe(anyBody, options)).type.toBe<
      (self: HttpClientRequest.HttpClientRequest) => HttpClientRequest.HttpClientRequest
    >()
    expect(HttpClientRequest.bodyJson(anyBody, options)).type.toBe<
      (self: HttpClientRequest.HttpClientRequest) => Result
    >()
    expect(schemaBody(anyBody, options)).type.toBe<(self: HttpClientRequest.HttpClientRequest) => Result>()
  })
})
