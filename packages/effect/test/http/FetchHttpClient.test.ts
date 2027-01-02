import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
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
      assert.strictEqual(response.url, "https://example.test/?existing=1&value=a%23b")
      assert.strictEqual(yield* response.text, "hello")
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
      assert.strictEqual(web.body, source.body)
      assert.deepStrictEqual(new Uint8Array(yield* Effect.promise(() => web.arrayBuffer())), new Uint8Array([1, 2, 3]))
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
      assert.strictEqual(web.body, source.body)
      assert.strictEqual(yield* Effect.promise(() => web.text()), "done")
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
      assert.deepStrictEqual(calls, ["first", "second", "override"])
    }).pipe(Effect.provide(FetchHttpClient.layer)))

  it.effect("refuses redirects with a polyfilled fetch before sending", () =>
    Effect.gen(function*() {
      const error = yield* HttpClient.get("https://example.test/").pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          Object.assign(makeFetch(() => assert.fail("fetch must not be called")), { polyfill: true })
        ),
        Effect.provideService(HttpClient.SuppressRedirects, true),
        Effect.flip
      )
      assert.strictEqual(error.reason._tag, "UnsupportedError")
    }).pipe(Effect.provide(FetchHttpClient.layer)))

  it.effect("fails with TransportError when suppressing redirects without a global fetch", () =>
    Effect.gen(function*() {
      vi.stubGlobal("fetch", undefined)
      const error = yield* HttpClient.get("https://example.test/").pipe(
        Effect.provideService(HttpClient.SuppressRedirects, true),
        Effect.flip
      )
      assert.strictEqual(error.reason._tag, "TransportError")
    }).pipe(Effect.provide(FetchHttpClient.layer)))

  it.effect("fails with RedirectError when a browser hides the suppressed redirect", () =>
    Effect.gen(function*() {
      const error = yield* HttpClient.get("https://example.test/").pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "follow" }),
        Effect.provideService(
          FetchHttpClient.Fetch,
          makeFetch(async (_input, init) =>
            // Only a browser makes these, with status 0 and no headers.
            init?.redirect === "manual"
              ? Object.defineProperty(Response.error(), "type", { value: "opaqueredirect" })
              : new Response("followed")
          )
        ),
        Effect.provideService(HttpClient.SuppressRedirects, true),
        Effect.flip
      )
      assert.strictEqual(error.reason._tag, "RedirectError")
    }).pipe(Effect.provide(FetchHttpClient.layer)))

  describe("streaming request bodies", () => {
    it.effect("rejects unsupported streaming without sending the request", () =>
      Effect.gen(function*() {
        const FetchHttpClient = yield* loadUnsupportedRuntime()
        const error = yield* HttpClient.execute(streamRequest()).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, makeFetch(() => assert.fail("fetch must not be called"))),
          Effect.flip
        )

        assert.strictEqual(error.reason._tag, "EncodeError")
        assert.strictEqual(error.reason.description, "Streaming request bodies are not supported in this runtime")
      }))

    it.effect("buffers unsupported streaming only when explicitly opted in", () =>
      Effect.gen(function*() {
        const FetchHttpClient = yield* loadUnsupportedRuntime()
        const response = yield* HttpClient.execute(streamRequest()).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(
            FetchHttpClient.Fetch,
            makeFetch(async (_input, init) => {
              assert.instanceOf(init?.body, ArrayBuffer)
              assert.deepStrictEqual(new Uint8Array(init.body), new Uint8Array([104, 101, 108, 108, 111]))
              assert.strictEqual(new Headers(init.headers).get("content-type"), "application/octet-stream")
              return new Response(init.body)
            })
          ),
          Effect.provideService(FetchHttpClient.StreamBodyFallback, "buffer")
        )

        assert.strictEqual(yield* response.text, "hello")
      }))

    it.effect("sends with the checked global fetch when it is replaced while buffering", () =>
      Effect.gen(function*() {
        const FetchHttpClient = yield* loadUnsupportedRuntime()
        vi.stubGlobal(
          "fetch",
          makeFetch(async function(this: unknown) {
            assert.strictEqual(this, globalThis)
            return new Response("checked")
          })
        )
        const polyfill = Object.assign(makeFetch(async () => new Response("replaced")), { polyfill: true })
        const response = yield* HttpClientRequest.post("https://example.test/upload").pipe(
          HttpClientRequest.bodyStream(
            Stream.fromEffect(Effect.sync(() => {
              vi.stubGlobal("fetch", polyfill)
              return new Uint8Array([1])
            }))
          ),
          HttpClient.execute,
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.StreamBodyFallback, "buffer"),
          Effect.provideService(HttpClient.SuppressRedirects, true)
        )

        assert.strictEqual(yield* response.text, "checked")
      }))

    it.effect("keeps supported request bodies streaming with duplex half", () =>
      Effect.gen(function*() {
        const response = yield* HttpClient.execute(streamRequest()).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(
            FetchHttpClient.Fetch,
            makeFetch(async (input, init) => {
              assert.instanceOf(init?.body, ReadableStream)
              assert.strictEqual((init as RequestInit & { duplex?: string }).duplex, "half")
              return new Response(await new NativeRequest(input, init).text())
            })
          )
        )

        assert.strictEqual(yield* response.text, "hello")
      }))
  })
})
