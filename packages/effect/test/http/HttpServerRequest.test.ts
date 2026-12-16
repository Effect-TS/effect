import { describe, expectTypeOf, it } from "@effect/vitest"
import { Effect, Schema, Stream } from "effect"
import { HttpBody, HttpClientRequest, HttpClientResponse, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Option from "effect/Option"
import { Assert } from "effect/testing"

describe("HttpServerRequest", () => {
  it.effect("urlParamsBody preserves leading question marks", () =>
    Effect.gen(function*() {
      const body = "??name=value"
      const clientRequest = HttpClientRequest.post("http://localhost/", {
        body: HttpBody.text(body, "application/x-www-form-urlencoded")
      })
      for (
        const message of [
          HttpServerRequest.fromWeb(new Request("http://localhost/", { method: "POST", body })),
          HttpServerRequest.fromClientRequest(clientRequest),
          HttpClientResponse.fromWeb(clientRequest, new Response(body)),
          HttpServerResponse.toClientResponse(HttpServerResponse.text(body))
        ]
      ) {
        Assert.equals([...yield* message.urlParamsBody], [["??name", "value"]])
      }
    }))

  it("preserves an extension method through web-server-client conversion", () => {
    const request = HttpServerRequest.fromWeb(new Request("http://localhost/", { method: "PROPFIND" }))
    expectTypeOf(request.method).toEqualTypeOf<string>()
    Assert.strictEquals(request.method, "PROPFIND")

    const forwarded = HttpServerRequest.toClientRequest(request)
    expectTypeOf(forwarded.method).toEqualTypeOf<string>()
    Assert.strictEquals(forwarded.method, "PROPFIND")
    Assert.strictEquals(HttpServerRequest.fromClientRequest(forwarded).method, "PROPFIND")
  })

  it.effect("preserves FormData through client-server-client conversion", () =>
    Effect.gen(function*() {
      const formData = new FormData()
      formData.set("name", "alice")
      const clientRequest = HttpClientRequest.post("https://example.com/upload").pipe(
        HttpClientRequest.bodyFormData(formData)
      )

      const roundTrip = HttpServerRequest.toClientRequest(HttpServerRequest.fromClientRequest(clientRequest))
      const webRequest = yield* HttpClientRequest.toWeb(roundTrip)
      const parsed = yield* Effect.tryPromise({
        try: () => webRequest.formData(),
        catch: () => undefined
      }).pipe(Effect.option)

      Assert.equals(
        {
          multipartMime: webRequest.headers.get("content-type")?.startsWith("multipart/form-data; boundary=") ?? false,
          name: Option.isSome(parsed) ? parsed.value.get("name") : undefined
        },
        { multipartMime: true, name: "alice" }
      )
    }))

  it("toClientRequest", async () => {
    const serverRequest = HttpServerRequest.fromWeb(
      new Request("http://localhost:3000/todos/1?a=1&a=2#top", {
        method: "POST",
        headers: {
          "host": "localhost:3000",
          "content-type": "application/json",
          "content-length": "13",
          "x-test": "ok"
        },
        body: "{\"foo\":\"bar\"}"
      })
    )
    const clientRequest = HttpServerRequest.toClientRequest(serverRequest)

    Assert.isTrue(HttpClientRequest.isHttpClientRequest(clientRequest))
    Assert.strictEquals(clientRequest.method, "POST")
    Assert.strictEquals(clientRequest.url, "http://localhost:3000/todos/1")
    Assert.some(clientRequest.hash, "top")
    Assert.strictEquals(clientRequest.headers["content-type"], "application/json")
    Assert.strictEquals(clientRequest.headers["content-length"], "13")
    Assert.strictEquals(clientRequest.headers["x-test"], "ok")
    Assert.equals([...clientRequest.urlParams], [["a", "1"], ["a", "2"]])
    Assert.strictEquals(clientRequest.body._tag, "Stream")

    if (clientRequest.body._tag === "Stream") {
      Assert.strictEquals(
        await Effect.runPromise(clientRequest.body.stream.pipe(
          Stream.decodeText(),
          Stream.mkString
        )),
        "{\"foo\":\"bar\"}"
      )
    }
  })

  it("toClientRequest ignores malformed or unsafe content lengths", () => {
    for (const contentLength of ["2junk", "1.5", "1e3", "9007199254740992"]) {
      const clientRequest = HttpServerRequest.toClientRequest(
        HttpServerRequest.fromWeb(
          new Request("http://localhost:3000", {
            method: "POST",
            headers: { "content-length": contentLength },
            body: "hello"
          })
        )
      )

      Assert.strictEquals(clientRequest.headers["content-length"], undefined)
      Assert.strictEquals(clientRequest.body._tag, "Stream")
      if (clientRequest.body._tag === "Stream") {
        Assert.strictEquals(clientRequest.body.contentLength, undefined)
      }
    }
  })

  it("toClientRequest keeps empty bodies empty", () => {
    const clientRequest = HttpServerRequest.toClientRequest(
      HttpServerRequest.fromWeb(
        new Request("http://localhost:3000/todos/1", {
          method: "GET",
          headers: {
            "content-type": "application/json",
            "x-test": "ok"
          }
        })
      )
    )

    Assert.strictEquals(clientRequest.body._tag, "Empty")
    Assert.strictEquals(clientRequest.headers["content-type"], "application/json")
    Assert.strictEquals(clientRequest.headers["x-test"], "ok")
  })

  it.effect("fromClientRequest preserves request metadata and shares concurrent stream body accessors", () =>
    Effect.gen(function*() {
      const clientRequest = HttpClientRequest.post(new URL("http://localhost:3000/items?existing=1#top")).pipe(
        HttpClientRequest.appendUrlParam("page", "1"),
        HttpClientRequest.setHeader("cookie", "session=123"),
        HttpClientRequest.bodyJsonUnsafe({ foo: "bar" })
      )

      const request = HttpServerRequest.fromClientRequest(clientRequest)
      const arrayBuffer = yield* request.arrayBuffer

      Assert.strictEquals(request.source, clientRequest)
      Assert.strictEquals(request.method, "POST")
      Assert.strictEquals(request.originalUrl, "http://localhost:3000/items?existing=1&page=1#top")
      Assert.strictEquals(request.url, "/items?existing=1&page=1#top")
      Assert.strictEquals(request.headers["content-type"], "application/json")
      Assert.strictEquals(request.cookies.session, "123")
      Assert.equals(yield* request.json, { foo: "bar" })
      Assert.strictEquals(yield* request.text, "{\"foo\":\"bar\"}")
      Assert.strictEquals(new TextDecoder().decode(new Uint8Array(arrayBuffer)), "{\"foo\":\"bar\"}")
    }))

  it.effect("fromClientRequest exposes FormData bodies as multipart parts", () =>
    Effect.gen(function*() {
      const formData = new FormData()
      formData.append("name", "alice")
      formData.append("file", new Blob(["hello"], { type: "text/plain" }), "hello.txt")

      const request = HttpServerRequest.fromClientRequest(
        HttpClientRequest.post("/upload").pipe(
          HttpClientRequest.bodyFormData(formData)
        )
      )
      const parts = yield* Stream.runCollect(request.multipartStream)

      Assert.strictEquals(parts.length, 2)
      Assert.strictEquals(parts[0]?._tag, "Field")
      if (parts[0]?._tag === "Field") {
        Assert.strictEquals(parts[0].key, "name")
        Assert.strictEquals(parts[0].value, "alice")
      }
      Assert.strictEquals(parts[1]?._tag, "File")
      if (parts[1]?._tag === "File") {
        Assert.strictEquals(parts[1].key, "file")
        Assert.strictEquals(parts[1].name, "hello.txt")
        Assert.strictEquals(parts[1].contentType, "text/plain")
        Assert.strictEquals(new TextDecoder().decode(yield* parts[1].contentEffect), "hello")
      }
    }))

  it.effect("reads a raw BodyInit after conversion from a client request", () =>
    Effect.gen(function*() {
      const client = HttpClientRequest.setBody(HttpClientRequest.post("https://example.com"), HttpBody.raw("abc"))
      const server = HttpServerRequest.fromClientRequest(client)
      Assert.strictEquals(yield* server.text, "abc")
    }))

  it.effect("reads raw BodyInit bytes after conversion from a client request", () =>
    Effect.gen(function*() {
      const client = HttpClientRequest.setBody(HttpClientRequest.post("https://example.com"), HttpBody.raw("abc"))
      const server = HttpServerRequest.fromClientRequest(client)
      Assert.equals(new Uint8Array(yield* server.arrayBuffer), new Uint8Array([97, 98, 99]))
    }))

  it.effect("streams a raw URLSearchParams after conversion from a client request", () =>
    Effect.gen(function*() {
      const client = HttpClientRequest.setBody(
        HttpClientRequest.post("https://example.com"),
        HttpBody.raw(new URLSearchParams({ a: "1", b: "two" }))
      )
      const server = HttpServerRequest.fromClientRequest(client)
      Assert.strictEquals(yield* server.stream.pipe(Stream.decodeText(), Stream.mkString), "a=1&b=two")
    }))

  it.effect("urlParamsBody preserves a leading BOM", () =>
    Effect.gen(function*() {
      const request = HttpServerRequest.fromWeb(
        new Request("http://localhost/", { method: "POST", body: "\uFEFFname=value" })
      )
      Assert.equals([...yield* request.urlParamsBody], [["\uFEFFname", "value"]])
    }))

  it.effect("schemaBodyJson applies parse options", () =>
    Effect.gen(function*() {
      const request = HttpServerRequest.fromWeb(
        new Request("http://localhost:3000", {
          method: "POST",
          headers: {
            "content-type": "application/json"
          },
          body: JSON.stringify({
            status: "ok",
            name: "svc",
            sha: "abc",
            version: "1.0.0"
          })
        })
      )
      const schema = Schema.Struct({
        status: Schema.String,
        name: Schema.String
      })

      const decoded = yield* HttpServerRequest.schemaBodyJson(schema, {
        onExcessProperty: "ignore",
        reviver: (key, value) => key === "status" ? "revived" : value
      }).pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request)
      )
      Assert.strictEquals(decoded.status, "revived")
      Assert.strictEquals(decoded.name, "svc")
      Assert.isFalse("sha" in decoded)
      Assert.isFalse("version" in decoded)
    }))

  describe("toURL", () => {
    const cases: ReadonlyArray<[url: string, headers: Record<string, string>, expected: string]> = [
      ["https://example.test/a?b=1", { host: "example.test" }, "https://example.test/a?b=1"],
      ["http://example.test/a", { host: "example.test", "x-forwarded-proto": "https" }, "http://example.test/a"]
    ]
    for (const [url, headers, expected] of cases) {
      it(`${url} ${JSON.stringify(headers)} -> ${expected}`, () => {
        const request = HttpServerRequest.fromWeb(new Request(url, { headers }))
        Assert.strictEquals(Option.getOrThrow(HttpServerRequest.toURL(request)).href, expected)
      })
    }
  })

  it("remoteAddress defaults to none for web requests", () => {
    const request = HttpServerRequest.fromWeb(new Request("http://example.com"))
    Assert.isNone(request.remoteAddress)
  })

  it("modify distinguishes missing and explicit none remoteAddress", () => {
    const request = HttpServerRequest.fromWeb(new Request("http://example.com"))
    const withRemoteAddress = request.modify({ remoteAddress: Option.some("127.0.0.1") })

    Assert.some(withRemoteAddress.remoteAddress, "127.0.0.1")
    Assert.some(withRemoteAddress.modify({}).remoteAddress, "127.0.0.1")
    Assert.isNone(withRemoteAddress.modify({ remoteAddress: Option.none() }).remoteAddress)
  })
})
