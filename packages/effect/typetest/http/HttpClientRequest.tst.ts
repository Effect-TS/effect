import { type Effect, Schema } from "effect"
import { type HttpBody, HttpClientRequest } from "effect/http"
import { describe, expect, it } from "tstyche"

declare const request: HttpClientRequest.HttpClientRequest

type Result = Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError>

const options = { contentType: "application/ld+json" }
const schemaBody = HttpClientRequest.schemaBodyJson(Schema.Unknown)

describe("HttpClientRequest", () => {
  it("resolves data-first JSON body calls when the body matches the options shape", () => {
    expect(HttpClientRequest.bodyJsonUnsafe(request, options)).type.toBe<HttpClientRequest.HttpClientRequest>()
    expect(HttpClientRequest.bodyJson(request, options)).type.toBe<Result>()
    expect(schemaBody(request, options)).type.toBe<Result>()
  })
})
