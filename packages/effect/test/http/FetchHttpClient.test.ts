import { describe, it } from "@effect/vitest"
import { Effect, Option, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Assert } from "effect/testing"
import { afterEach, vi } from "vitest"

const NativeRequest = globalThis.Request

const makeFetch = (
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof globalThis.fetch => Object.assign(fetch, { preconnect: () => {} })

// Model browsers that stringify stream bodies and never read the duplex option,
// then load a fresh module so support is detected against the stub.
const loadUnsupportedRuntime = () => {
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(input, {
          method: init?.method ?? "GET",
          headers: init?.headers ?? {},
          body: init?.body instanceof ReadableStream ? String(init.body) : init?.body ?? null
        })
      }
    }
  )
  vi.resetModules()
  return Effect.promise(() => import("effect/http/FetchHttpClient"))
}

const streamRequest = () =>
  HttpClientRequest.post("https://example.test/upload").pipe(
    HttpClientRequest.bodyStream(Stream.make(new Uint8Array([104, 101]), new Uint8Array([108, 108, 111])), {
      contentType: "application/octet-stream"
    })
  )

describe("FetchHttpClient", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.effect("sends bodies from Web requests", () =>
    Effect.gen(function*() {
      const request = HttpClientRequest.fromWeb(
        new Request("https://example.test/?existing=1#fragment", { method: "POST", body: "hello" })
      ).pipe(HttpClientRequest.setUrlParam("value", "a#b"))
      const client = yield* HttpClient.HttpClient
      const response = yield* client.execute(request)
      Assert.strictEquals(response.url, "https://example.test/?existing=1&value=a%23b")
      Assert.strictEquals(yield* response.text, "hello")
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.Fetch,
        makeFetch(async (...args) => new Response(await new Request(...args).text()))
      )
    ))

  it.effect("exposes the original Web response body", () => {
    const source = new Response(new Uint8Array([1, 2, 3]))
    return Effect.gen(function*() {
      const response = yield* HttpClient.get("https://example.test/archive.tgz")
      const web = Option.getOrThrow(HttpClientResponse.toWeb(response))
      // Runtimes like workerd only accept the original body for known-length writes.
      Assert.strictEquals(web.body, source.body)
      Assert.equals(new Uint8Array(yield* Effect.promise(() => web.arrayBuffer())), new Uint8Array([1, 2, 3]))
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(async () => source, { preconnect: () => {} })
      )
    )
  })

  it.effect("exposes the original Web response body while streaming an upload", () => {
    const source = new Response("done")
    return Effect.gen(function*() {
      const response = yield* HttpClient.execute(
        HttpClientRequest.post("https://example.test/upload").pipe(
          HttpClientRequest.bodyStream(Stream.make(new Uint8Array([1, 2, 3])))
        )
      )
      const web = Option.getOrThrow(HttpClientResponse.toWeb(response))
      Assert.strictEquals(web.body, source.body)
      Assert.strictEquals(yield* Effect.promise(() => web.text()), "done")
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(async () => source, { preconnect: () => {} })
      )
    )
  })

  it.effect("uses the current globalThis.fetch on each request by default", () =>
    Effect.gen(function*() {
      const calls: Array<string> = []
      const stubFetch = (label: string) => {
        vi.stubGlobal(
          "fetch",
          makeFetch(async () => {
            calls.push(label)
            return new Response()
          })
        )
      }
      stubFetch("first")
      const client = yield* HttpClient.HttpClient
      yield* client.get("https://example.test/1")
      stubFetch("second")
      yield* client.get("https://example.test/2")
      yield* client.get("https://example.test/3").pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          makeFetch(async () => {
            calls.push("override")
            return new Response()
          })
        )
      )
      Assert.equals(calls, ["first", "second", "override"])
    }).pipe(Effect.provide(FetchHttpClient.layer)))

  describe("streaming request bodies", () => {
    it.effect("rejects unsupported streaming without sending the request", () =>
      Effect.gen(function*() {
        const FetchHttpClient = yield* loadUnsupportedRuntime()
        const error = yield* HttpClient.execute(streamRequest()).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, makeFetch(() => Assert.fail("fetch must not be called"))),
          Effect.flip
        )

        Assert.strictEquals(error.reason._tag, "EncodeError")
        Assert.strictEquals(error.reason.description, "Streaming request bodies are not supported in this runtime")
      }))

    it.effect("buffers unsupported streaming only when explicitly opted in", () =>
      Effect.gen(function*() {
        const FetchHttpClient = yield* loadUnsupportedRuntime()
        const response = yield* HttpClient.execute(streamRequest()).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(
            FetchHttpClient.Fetch,
            makeFetch(async (_input, init) => {
              Assert.instanceOf(init?.body, ArrayBuffer)
              Assert.equals(new Uint8Array(init.body), new Uint8Array([104, 101, 108, 108, 111]))
              Assert.strictEquals(new Headers(init.headers).get("content-type"), "application/octet-stream")
              return new Response(init.body)
            })
          ),
          Effect.provideService(FetchHttpClient.StreamBodyFallback, "buffer")
        )

        Assert.strictEquals(yield* response.text, "hello")
      }))

    it.effect("keeps supported request bodies streaming with duplex half", () =>
      Effect.gen(function*() {
        const response = yield* HttpClient.execute(streamRequest()).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(
            FetchHttpClient.Fetch,
            makeFetch(async (input, init) => {
              Assert.instanceOf(init?.body, ReadableStream)
              Assert.strictEquals((init as RequestInit & { duplex?: string }).duplex, "half")
              return new Response(await new NativeRequest(input, init).text())
            })
          )
        )

        Assert.strictEquals(yield* response.text, "hello")
      }))
  })
})
