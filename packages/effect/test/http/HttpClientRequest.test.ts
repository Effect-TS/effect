import { describe, expectTypeOf, it } from "@effect/vitest"
import { ByteSize, Effect, FileSystem, Formatter, Redacted, Stream } from "effect"
import { Headers, HttpBody, HttpClientRequest } from "effect/http"
import * as Option from "effect/Option"
import { Assert } from "effect/testing"
import { inspect } from "node:util"
import { gunzipSync, inflateSync } from "node:zlib"

describe("HttpClientRequest", () => {
  describe("compressBody", () => {
    const url = "https://example.com"
    const text = "hello compression ".repeat(100)
    const bytes = new TextEncoder().encode(text)

    it.each(
      [
        { name: "bytes", body: HttpBody.uint8Array(bytes, "application/custom"), expected: text, algorithm: "gzip" },
        { name: "lazy text", body: HttpBody.text(text), expected: text, algorithm: "gzip" },
        { name: "JSON", body: HttpBody.jsonUnsafe({ text }), expected: JSON.stringify({ text }), algorithm: "gzip" },
        { name: "deflate", body: HttpBody.uint8Array(bytes), expected: text, algorithm: "deflate" }
      ] as const
    )("round-trips $name as compressed bytes", async ({ algorithm, body, expected }) => {
      const original = HttpClientRequest.post(url).pipe(HttpClientRequest.setBody(body))
      const effect: Effect.Effect<HttpClientRequest.HttpClientRequest> = HttpClientRequest.compressBody(
        original,
        algorithm
      )
      const request = await Effect.runPromise(effect)
      Assert.strictEquals(request.body._tag, "Uint8Array")
      if (request.body._tag !== "Uint8Array") {
        throw new Error("Expected a compressed Uint8Array body")
      }
      const decompress = algorithm === "gzip" ? gunzipSync : inflateSync
      Assert.strictEquals(decompress(request.body.body).toString(), expected)
      Assert.strictEquals(request.body.text, undefined)
      Assert.strictEquals(request.body.contentType, body.contentType)
      Assert.strictEquals(request.body.contentLength, request.body.body.byteLength)
      Assert.strictEquals(request.headers["content-type"], body.contentType)
      Assert.strictEquals(request.headers["content-encoding"], algorithm)
      Assert.strictEquals(request.headers["content-length"], String(request.body.body.byteLength))
      const web = await Effect.runPromise(HttpClientRequest.toWeb(request))
      Assert.strictEquals(decompress(new Uint8Array(await web.arrayBuffer())).toString(), expected)
      Assert.strictEquals(await Effect.runPromise(HttpClientRequest.compressBody(request, algorithm)), request)
    })

    it.each([
      { text: "a".repeat(1023), options: undefined, compressed: false },
      { text: "a".repeat(1024), options: undefined, compressed: true },
      { text: "éé", options: { minSize: 5 }, compressed: false },
      { text: "éé", options: { minSize: 4 }, compressed: true }
    ])("applies the byte threshold at $options with $text.length characters", async ({ compressed, options, text }) => {
      const original = HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(text))
      const request = await Effect.runPromise(original.pipe(HttpClientRequest.compressBody("gzip", options)))
      if (compressed) {
        Assert.strictEquals(request.headers["content-encoding"], "gzip")
        Assert.strictEquals(request.body._tag, "Uint8Array")
        if (request.body._tag === "Uint8Array") {
          Assert.strictEquals(gunzipSync(request.body.body).toString(), text)
        }
      } else {
        Assert.strictEquals(request, original)
        Assert.strictEquals(request.headers["content-encoding"], undefined)
      }
    })

    it.effect("leaves unsupported bodies and existing content encodings unchanged", () =>
      Effect.gen(function*() {
        for (const body of [HttpBody.empty, HttpBody.formData(new FormData()), HttpBody.raw(bytes)]) {
          const original = HttpClientRequest.post(url).pipe(HttpClientRequest.setBody(body))
          const request = yield* HttpClientRequest.compressBody(original, "gzip", { minSize: 0 })
          Assert.strictEquals(request, original)
          Assert.strictEquals(request.headers["content-encoding"], undefined)
        }
        for (const encoding of ["identity", "deflate", "gzip"]) {
          const original = HttpClientRequest.post(url).pipe(
            HttpClientRequest.bodyText(text),
            HttpClientRequest.setHeader("Content-Encoding", encoding)
          )
          Assert.strictEquals(yield* HttpClientRequest.compressBody(original, "gzip"), original)
        }
      }))

    it.each([
      { name: "known length", text, contentLength: bytes.byteLength },
      { name: "unknown length below minSize", text: "tiny", contentLength: undefined }
    ])("compresses a stream with $name without a content length", async ({ contentLength, text }) => {
      const source = new TextEncoder().encode(text)
      const original = HttpClientRequest.post(url).pipe(
        HttpClientRequest.bodyStream(Stream.make(source.subarray(0, 2), source.subarray(2)), {
          contentType: "text/plain",
          contentLength
        })
      )
      const request = await Effect.runPromise(original.pipe(HttpClientRequest.compressBody("gzip")))
      Assert.strictEquals(request.body._tag, "Stream")
      Assert.strictEquals(request.headers["content-length"], undefined)
      Assert.strictEquals(request.headers["content-encoding"], "gzip")
      Assert.strictEquals(request.headers["content-type"], "text/plain")
      if (request.body._tag === "Stream") {
        Assert.strictEquals(request.body.contentLength, undefined)
        const compressed = await Effect.runPromise(Stream.mkUint8Array(request.body.stream))
        Assert.strictEquals(gunzipSync(compressed).toString(), text)
      }
    })

    it.each([
      { name: "bytes", body: HttpBody.uint8Array(bytes, "text/plain") },
      { name: "stream", body: HttpBody.stream(Stream.make(bytes), "text/plain") }
    ])("preserves an explicit Content-Type when compressing $name", async ({ body }) => {
      const request = await Effect.runPromise(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.setBody(body),
          HttpClientRequest.setHeader("content-type", "application/json"),
          HttpClientRequest.compressBody("gzip")
        )
      )
      Assert.strictEquals(request.headers["content-encoding"], "gzip")
      Assert.strictEquals(request.headers["content-type"], "application/json")
    })

    it("does not add a Content-Type when compressing a request without one", async () => {
      const request = await Effect.runPromise(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.bodyText(text),
          HttpClientRequest.removeHeader("content-type"),
          HttpClientRequest.compressBody("gzip")
        )
      )
      Assert.strictEquals(request.headers["content-encoding"], "gzip")
      Assert.strictEquals(request.headers["content-type"], undefined)
    })
  })

  it("preserves an extension method from a web request without claiming it is a known method", () => {
    const request = HttpClientRequest.fromWeb(new Request("http://localhost/", { method: "PROPFIND" }))
    expectTypeOf(request.method).toEqualTypeOf<string>()
    Assert.strictEquals(request.method, "PROPFIND")
  })

  describe("bodyFile", () => {
    const oversized = 9007199254740993n
    const fileSystem = (size: bigint) =>
      FileSystem.makeNoop({
        stat: () => Effect.succeed({ size: ByteSize.bytes(size) } as FileSystem.File.Info),
        stream: () => Stream.empty
      })

    it.each([
      { name: "unsafe bigint offset", size: oversized + 3n, options: { offset: oversized }, expected: 3 },
      { name: "range past EOF", size: 6n, options: { offset: 7 }, expected: 0 }
    ])("sets the exact outgoing Content-Length for $name", async ({ expected, options, size }) => {
      const request = await Effect.runPromise(
        HttpClientRequest.post("https://example.com").pipe(
          HttpClientRequest.bodyText("stale"),
          HttpClientRequest.bodyFile("x", { ...options, contentType: "application/octet-stream" }),
          Effect.provideService(FileSystem.FileSystem, fileSystem(size))
        )
      )
      Assert.strictEquals(request.body._tag, "Stream")
      if (request.body._tag === "Stream") {
        Assert.strictEquals(request.body.contentLength, expected)
      }
      Assert.strictEquals(request.headers["content-length"], String(expected))
      Assert.strictEquals(request.headers["content-type"], "application/octet-stream")
      const web = await Effect.runPromise(HttpClientRequest.toWeb(request))
      Assert.strictEquals(web.headers.get("content-length"), String(expected))
    })

    it("propagates typed BadArgument from file range validation", async () => {
      const request = HttpClientRequest.bodyFile(HttpClientRequest.post("https://example.com"), "x", {
        // @ts-expect-error Exercise runtime validation of malformed input.
        bytesToRead: "garbage"
      })
      const error = await Effect.runPromise(request.pipe(
        Effect.flip,
        Effect.provideService(FileSystem.FileSystem, fileSystem(6n))
      ))
      Assert.strictEquals(error._tag, "PlatformError")
      Assert.strictEquals(error.reason._tag, "BadArgument")
    })
  })

  describe("appendUrl", () => {
    it("joins segments without slashes", () => {
      const request = HttpClientRequest.get("base").pipe(
        HttpClientRequest.appendUrl("users")
      )

      Assert.strictEquals(request.url, "base/users")
    })

    it("avoids double slashes", () => {
      const request = HttpClientRequest.get("base/").pipe(
        HttpClientRequest.appendUrl("/users")
      )

      Assert.strictEquals(request.url, "base/users")
    })

    it("preserves existing slash", () => {
      const request = HttpClientRequest.get("base/").pipe(
        HttpClientRequest.appendUrl("users")
      )

      Assert.strictEquals(request.url, "base/users")
    })

    it("preserves leading slash", () => {
      const request = HttpClientRequest.get("base").pipe(
        HttpClientRequest.appendUrl("/users")
      )

      Assert.strictEquals(request.url, "base/users")
    })

    it("no-ops on empty path", () => {
      const request = HttpClientRequest.get("base").pipe(
        HttpClientRequest.appendUrl("")
      )

      Assert.strictEquals(request.url, "base")
    })
  })

  describe("bodyFormDataRecord", () => {
    it("creates a form data body from a record", () => {
      const request = HttpClientRequest.post("/").pipe(
        HttpClientRequest.bodyFormDataRecord({
          a: "a",
          b: 1,
          c: true,
          d: null,
          e: undefined,
          f: ["x", 2, false, null, undefined]
        })
      )

      Assert.strictEquals(request.body._tag, "FormData")
      if (request.body._tag === "FormData") {
        Assert.strictEquals(request.body.formData.get("a"), "a")
        Assert.strictEquals(request.body.formData.get("b"), "1")
        Assert.strictEquals(request.body.formData.get("c"), "true")
        Assert.isFalse(request.body.formData.has("d"))
        Assert.isFalse(request.body.formData.has("e"))
        Assert.strictEquals(request.body.formData.getAll("f").join(","), "x,2,false")
      }
    })

    it("removes content headers when switching to form data", () => {
      const request = HttpClientRequest.post("/").pipe(
        HttpClientRequest.bodyText("hello"),
        HttpClientRequest.bodyFormDataRecord({ a: "a" })
      )

      Assert.strictEquals(request.headers["content-type"], undefined)
      Assert.strictEquals(request.headers["content-length"], undefined)
    })
  })

  describe("setBody", () => {
    it("removes stale content length when the replacement body has no known length", () => {
      const request = HttpClientRequest.bodyText(HttpClientRequest.post("https://example.com"), "abc").pipe(
        HttpClientRequest.setBody(HttpBody.stream(Stream.empty))
      )

      Assert.strictEquals(request.headers["content-length"], undefined)
    })
  })

  describe("appendHeader", () => {
    it("joins onto an existing header", () => {
      const request = HttpClientRequest.get("/").pipe(
        HttpClientRequest.setHeader("Accept", "text/html"),
        HttpClientRequest.appendHeader("accept", "application/json")
      )

      Assert.strictEquals(request.headers.accept, "text/html, application/json")
    })
  })

  describe("removeHeader", () => {
    it("removes an existing header", () => {
      const request = HttpClientRequest.get("/").pipe(
        HttpClientRequest.setHeader("X-Test", "ok"),
        HttpClientRequest.removeHeader("X-Test")
      )

      Assert.strictEquals(request.headers["x-test"], undefined)
    })

    it("no-ops on a missing header", () => {
      const request = HttpClientRequest.get("/").pipe(
        HttpClientRequest.setHeader("X-Test", "ok")
      )
      const removed = HttpClientRequest.removeHeader(request, "X-Missing")

      Assert.equals(removed.headers, request.headers)
    })

    it("preserves the request prototype", () => {
      const request = HttpClientRequest.get("/").pipe(
        HttpClientRequest.removeHeader("X-Test")
      )

      Assert.isTrue(HttpClientRequest.isHttpClientRequest(request))
    })
  })

  describe("updateHeaders", () => {
    it("transforms the header collection", () => {
      const request = HttpClientRequest.get("/").pipe(
        HttpClientRequest.setHeaders({ "X-A": "a", "X-B": "b" }),
        HttpClientRequest.updateHeaders((headers) => Headers.set(Headers.remove(headers, "X-A"), "X-C", "c"))
      )

      Assert.equals(request.headers, Headers.fromInput({ "x-b": "b", "x-c": "c" }))
    })

    it("preserves the request prototype", () => {
      const request = HttpClientRequest.get("/").pipe(
        HttpClientRequest.updateHeaders(Headers.set("X-Test", "ok"))
      )

      Assert.isTrue(HttpClientRequest.isHttpClientRequest(request))
      Assert.strictEquals(request.headers["x-test"], "ok")
    })

    it("supports the data-first overload", () => {
      const request = HttpClientRequest.get("/")
      const updated = HttpClientRequest.updateHeaders(request, Headers.set("X-Test", "ok"))

      Assert.strictEquals(updated.headers["x-test"], "ok")
    })
  })

  describe("hash", () => {
    it("stores hash as Option", () => {
      const request = HttpClientRequest.get(new URL("http://example.com/path?x=1#section"))
      Assert.some(request.hash, "section")
      const url = HttpClientRequest.toUrl(request)
      if (Option.isNone(url)) {
        throw new Error("Expected toUrl to return Some")
      }
      Assert.strictEquals(url.value.toString(), "http://example.com/path?x=1#section")
    })

    it("removes hash", () => {
      const request = HttpClientRequest.get("http://example.com").pipe(
        HttpClientRequest.setHash("section"),
        HttpClientRequest.removeHash
      )
      Assert.isNone(request.hash)
    })

    it("returns none for invalid url", () => {
      const request = HttpClientRequest.get("http://example.com").pipe(
        HttpClientRequest.setUrl("http://[::1")
      )
      Assert.isNone(HttpClientRequest.toUrl(request))
    })
  })

  describe("toJSON", () => {
    it("redacts sensitive query params in url and urlParams", () => {
      const request = HttpClientRequest.get("https://api.test/path?Signature=url-secret&page=1", {
        urlParams: { sig: "param-secret", q: "visible" }
      })

      Assert.strictEquals(
        (request.toJSON() as { readonly url: string }).url,
        "https://api.test/path?Signature=REDACTED&page=1"
      )
      const output = Formatter.format(request)
      Assert.isFalse(output.includes("url-secret"))
      Assert.isFalse(output.includes("param-secret"))
      Assert.isTrue(output.includes("visible"))
    })

    it("hides Redacted url params from inspection", () => {
      const request = HttpClientRequest.get("https://api.test/path").pipe(
        HttpClientRequest.setUrlParam("remote", Redacted.make("param-secret")),
        HttpClientRequest.appendUrlParam("q", "visible")
      )
      for (const output of [JSON.stringify(request), String(request), inspect(request)]) {
        Assert.isFalse(output.includes("param-secret"))
        Assert.isTrue(output.includes("visible"))
      }
    })
  })

  describe("web conversions", () => {
    it.effect("fromWeb", () =>
      Effect.gen(function*() {
        const webRequest = new Request("http://localhost:3000/todos/1?a=1&a=2#top", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": "13",
            "x-test": "ok"
          },
          body: "{\"foo\":\"bar\"}"
        })
        const request = HttpClientRequest.fromWeb(webRequest)

        Assert.strictEquals(request.method, "POST")
        Assert.strictEquals(request.url, "http://localhost:3000/todos/1")
        Assert.some(request.hash, "top")
        Assert.strictEquals(request.headers["content-type"], "application/json")
        Assert.strictEquals(request.headers["content-length"], "13")
        Assert.strictEquals(request.headers["x-test"], "ok")
        Assert.equals([...request.urlParams], [["a", "1"], ["a", "2"]])
        Assert.strictEquals(request.body._tag, "Raw")

        const webRequest2 = yield* HttpClientRequest.toWeb(request)
        Assert.strictEquals(yield* Effect.promise(() => webRequest2.text()), "{\"foo\":\"bar\"}")
      }))

    it("fromWeb ignores malformed or unsafe content lengths", () => {
      for (const contentLength of ["2junk", "1.5", "1e3", "9007199254740992"]) {
        const request = HttpClientRequest.fromWeb(
          new Request("http://localhost:3000", {
            method: "POST",
            headers: { "content-length": contentLength },
            body: "hello"
          })
        )

        Assert.strictEquals(request.headers["content-length"], undefined)
        Assert.strictEquals(request.body._tag, "Raw")
        if (request.body._tag === "Raw") {
          Assert.strictEquals(request.body.contentLength, undefined)
        }
      }
    })

    it.effect("toWeb stream body", () =>
      Effect.gen(function*() {
        const body = new Uint8Array([104, 101, 108, 108, 111])
        const request = HttpClientRequest.post("http://localhost:3000/stream").pipe(
          HttpClientRequest.bodyStream(Stream.succeed(body), {
            contentType: "text/plain",
            contentLength: body.length
          })
        )
        const webRequest = yield* HttpClientRequest.toWeb(request)

        Assert.strictEquals(webRequest.method, "POST")
        Assert.strictEquals(webRequest.url, "http://localhost:3000/stream")
        Assert.strictEquals(yield* Effect.promise(() => webRequest.text()), "hello")
      }))

    it("toWebResult returns failure for invalid url", () => {
      const request = HttpClientRequest.get("http://localhost").pipe(
        HttpClientRequest.setUrl("http://[::1")
      )
      const result = HttpClientRequest.toWebResult(request)

      Assert.strictEquals(result._tag, "Failure")
    })
  })
})
