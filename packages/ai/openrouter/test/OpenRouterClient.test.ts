import { OpenRouterClient } from "@effect/ai-openrouter"
import * as Errors from "@effect/ai-openrouter/internal/errors"
import { describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Exit, Layer, Option, Redacted, type Schema } from "effect"
import { HttpClient, type HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { Assert } from "effect/testing"

describe("OpenRouterClient", () => {
  it.effect("rejects unserializable bigint decision state with a typed error before making an HTTP call", () =>
    Effect.gen(function*() {
      const client = yield* OpenRouterClient.OpenRouterClient
      const exit = yield* client.createDecisions({
        model: "test-model",
        state: { n: 1n },
        questions: {
          urgent: {
            type: "noul",
            instructions: "Is this urgent?",
            criteria: { false: "Not urgent", true: "Urgent" }
          }
        }
      }).pipe(Effect.exit)

      Assert.equals(yield* MockHttpClient.requests, [])
      Assert.isExitFailure(exit)
      if (!Exit.isFailure(exit)) {
        return yield* Effect.die(new Error("Expected serialization to fail"))
      }
      Assert.isFalse(Cause.hasDies(exit.cause))
      const error = Option.getOrThrow(Cause.findErrorOption(exit.cause))
      Assert.strictEquals(error._tag, "AiError")
      Assert.strictEquals(error.module, "OpenRouterClient")
      Assert.strictEquals(error.method, "createDecisions")
      Assert.strictEquals(error.reason._tag, "InvalidRequestError")
    }).pipe(Effect.provide(makeTestLayer({
      _tag: "Json",
      body: {}
    }))))

  it.effect("redacts the API key in AI error context", () =>
    Effect.gen(function*() {
      const client = yield* OpenRouterClient.OpenRouterClient

      const result = yield* client.createChatCompletion({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hello" }]
      }).pipe(Effect.flip)

      Assert.strictEquals(result.reason._tag, "InvalidRequestError")
      const requests = yield* MockHttpClient.requests
      Assert.includes(requests[0]?.url, "/chat/completions")
      Assert.notIncludes(JSON.stringify(result), "sk-test-key")
    }).pipe(Effect.provide(makeTestLayer({
      _tag: "Json",
      status: 400,
      body: {
        error: {
          code: 400,
          message: "Bad request"
        }
      }
    }))))

  it.effect("surfaces the provider message on 401 AuthenticationError", () =>
    Effect.gen(function*() {
      const client = yield* OpenRouterClient.OpenRouterClient

      const result = yield* client.createChatCompletion({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hello" }]
      }).pipe(Effect.flip)

      Assert.strictEquals(result.reason._tag, "AuthenticationError")
      if (result.reason._tag !== "AuthenticationError") {
        return yield* Effect.die(new Error("Expected AuthenticationError"))
      }
      Assert.strictEquals(result.reason.kind, "InvalidKey")
      Assert.strictEquals(
        result.reason.description,
        "No auth credentials found (POST https://openrouter.ai/api/v1/chat/completions) [code: 401] [requestId: req_openrouter]"
      )
      Assert.includes(result.reason.message, "No auth credentials found")
    }).pipe(Effect.provide(makeTestLayer({
      _tag: "Json",
      status: 401,
      body: {
        error: {
          code: 401,
          message: "No auth credentials found"
        }
      },
      headers: { "x-request-id": "req_openrouter" }
    }))))

  it("preserves and truncates a fallback HTTP response", () => {
    const body = `${"a".repeat(200)}b`
    const reason = Errors.mapStatusCodeToReason({
      now: 0,
      status: 400,
      headers: {},
      message: undefined,
      metadata: { errorCode: null, errorType: null, requestId: null },
      method: "POST",
      url: "https://openrouter.ai/api/v1/chat/completions",
      http: { body }
    })

    Assert.strictEquals(reason._tag, "InvalidRequestError")
    if (reason._tag !== "InvalidRequestError") {
      throw new Error("Expected InvalidRequestError")
    }
    Assert.strictEquals(
      reason.description,
      `HTTP 400 (POST https://openrouter.ai/api/v1/chat/completions) Response: ${"a".repeat(200)}...`
    )
  })

  it.effect("surfaces the provider message on 403 AuthenticationError", () =>
    Effect.gen(function*() {
      const client = yield* OpenRouterClient.OpenRouterClient

      const result = yield* client.createChatCompletion({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hello" }]
      }).pipe(Effect.flip)

      Assert.strictEquals(result.reason._tag, "AuthenticationError")
      if (result.reason._tag !== "AuthenticationError") {
        return yield* Effect.die(new Error("Expected AuthenticationError"))
      }
      Assert.strictEquals(result.reason.kind, "InsufficientPermissions")
      Assert.includes(result.reason.description ?? "", "Key does not have permission")
      Assert.includes(result.reason.message, "Key does not have permission")
    }).pipe(Effect.provide(makeTestLayer({
      _tag: "Json",
      status: 403,
      body: {
        error: {
          code: 403,
          message: "Key does not have permission"
        }
      }
    }))))
})

type MockResponse =
  | {
    readonly _tag: "Json"
    readonly body: Schema.Json
    readonly status?: number | undefined
    readonly headers?: Record<string, string> | undefined
  }
  | {
    readonly _tag: "Sse"
    readonly events: ReadonlyArray<Schema.Json>
    readonly status?: number | undefined
    readonly headers?: Record<string, string> | undefined
  }

class MockOpenRouterResponse extends Context.Service<MockOpenRouterResponse, {
  readonly response: MockResponse
}>()("MockOpenRouterResponse") {}

class MockHttpClient extends Context.Service<MockHttpClient, {
  readonly requests: Effect.Effect<ReadonlyArray<HttpClientRequest.HttpClientRequest>>
}>()("MockHttpClient") {
  static requests = MockHttpClient.use((client) => client.requests)
}

const makeHttpClientContext = Effect.gen(function*() {
  const capturedRequests: Array<HttpClientRequest.HttpClientRequest> = []
  const mock = yield* MockOpenRouterResponse

  const httpClient = HttpClient.makeWith(
    Effect.fnUntraced(function*(requestEffect) {
      const request = yield* requestEffect
      capturedRequests.push(request)
      return makeResponse(request, mock.response)
    }),
    Effect.succeed as HttpClient.HttpClient.Preprocess<HttpClientError.HttpClientError, never>
  )

  const mockHttpClient: MockHttpClient["Service"] = {
    requests: Effect.sync(() => capturedRequests)
  }

  return Context.make(HttpClient.HttpClient, httpClient).pipe(
    Context.add(MockHttpClient, mockHttpClient)
  )
})

const HttpClientLayer = Layer.effectContext(makeHttpClientContext)

const makeTestLayer = (
  response: MockResponse,
  options: OpenRouterClient.Options = { apiKey: Redacted.make("sk-test-key") }
) =>
  OpenRouterClient.layer(options).pipe(
    Layer.provideMerge(HttpClientLayer),
    Layer.provide(Layer.succeed(MockOpenRouterResponse, { response }))
  )

const makeResponse = (
  request: HttpClientRequest.HttpClientRequest,
  response: MockResponse
): HttpClientResponse.HttpClientResponse => {
  const contentType = response._tag === "Json"
    ? "application/json"
    : "text/event-stream"
  const body = response._tag === "Json"
    ? JSON.stringify(response.body)
    : response.events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")

  return HttpClientResponse.fromWeb(
    request,
    new Response(body, {
      status: response.status ?? 200,
      headers: {
        "content-type": contentType,
        ...response.headers
      }
    })
  )
}
