import { assert, describe, it } from "@effect/vitest"
import { ByteSize, Effect, type Layer, Option, Ref } from "effect"
import {
  Htcpcp,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  type HttpServerError,
  HttpServerRequest,
  HttpServerResponse
} from "effect/http"

const toWeb = (
  routes: Layer.Layer<
    never,
    never,
    HttpRouter.HttpRouter | HttpRouter.Request<"Error", HttpServerError.HttpServerError>
  >
) =>
  Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
    ({ dispose }) => Effect.promise(dispose)
  )

const origin = "http://localhost"
const webRequest = (request: HttpClientRequest.HttpClientRequest) => HttpClientRequest.toWeb(request)

describe("Htcpcp", () => {
  it("round trips coffee addresses and accepts corrected localized schemes", () => {
    const parsed = Htcpcp.parseCoffeeUri("CAF%C3%A9://Example.COM:8080/pot-012?Cream,,Xylitol,")
    const uri = Option.getOrThrow(parsed)
    assert.deepStrictEqual(uri, { host: "example.com:8080", pot: "pot-012", additions: ["Cream", "Xylitol"] })
    assert.strictEqual(Htcpcp.formatCoffeeUri(uri), "coffee://example.com:8080/pot-012?Cream,Xylitol")
    for (const scheme of ["k%C3%A1va", "%4Baffee", "%E3%82%B3%E3%83%BC%E3%83%92%E3%83%BC", "koffie"]) {
      assert.isTrue(Option.isSome(Htcpcp.parseCoffeeUri(`${scheme}:/pot-0`)))
    }
    for (const invalid of ["http://example.com", "coffee://me@example.com", "coffee:/pot-a", "coffee:?%ZZ"]) {
      assert.isTrue(Option.isNone(Htcpcp.parseCoffeeUri(invalid)))
    }
  })

  it("reads additions and conditional safety with HTTP header syntax", () => {
    const header = "Cream;note=\"a,b\", Sugar; q=0.5; preference, Stevia;q=0, *;q=0.001"
    assert.deepStrictEqual(Option.getOrThrow(Htcpcp.parseAcceptAdditions(header)), [
      { name: "cream", quality: 1, parameters: new Map([["note", "a,b"]]) },
      { name: "sugar", quality: 0.5, parameters: new Map([["preference", undefined]]) },
      { name: "stevia", quality: 0, parameters: new Map() },
      { name: "*", quality: 0.001, parameters: new Map() }
    ])
    for (const invalid of ["Cream;q=1.01", "Cream;q=\"0.5\"", "Cream;name", "Cream;note=\"open", "Cream\n"]) {
      assert.isTrue(Option.isNone(Htcpcp.parseAcceptAdditions(invalid)), invalid)
    }
    assert.deepStrictEqual(Htcpcp.parseSafe(" IF-USER-AWAKE "), Option.some("if-user-awake"))
    assert.deepStrictEqual(Htcpcp.parseSafe("no"), Option.some("no"))
    assert.deepStrictEqual(Htcpcp.parseSafe("if-"), Option.none())
  })

  it("reads both forms of Alternates and ignores variants for other media types", () => {
    const value = "{\"/earl-grey\" {type message/teapot}}, {\"/\" 0.3 {type message/coffeepot}}, " +
      "{\"lemon,ginger\" 0.99 {description \"Lemon, ginger\"} {type MESSAGE/TEAPOT} {vendor-flag}}, " +
      "{\"index\" 1 {type text/html}}, proxy-rvsa=\"1.0, 2.5\""
    assert.deepStrictEqual(Option.getOrThrow(Htcpcp.parseAlternates(value)), [
      { uri: "/earl-grey", beverage: "tea", quality: 1 },
      { uri: "/", beverage: "coffee", quality: 0.3 },
      { uri: "lemon,ginger", beverage: "tea", quality: 0.99 }
    ])
    assert.isTrue(Option.isNone(Htcpcp.parseAlternates("{\"/tea\" 1 {type message/teapot}")))
  })

  it.effect("discovers teas without brewing and dispatches the selected variety and stop command", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<string>>([])
      const appliance = Htcpcp.makeHandler({
        coffee: ({ command, path }) =>
          Ref.update(calls, (calls) => [...calls, `${command} ${path}`]).pipe(
            Effect.as(HttpServerResponse.text("coffee"))
          ),
        teas: {
          "/earl-grey": ({ additions, command, path }) =>
            Ref.update(calls, (calls) => [...calls, `${command} ${path} ${additions.map((entry) => entry.name)}`])
              .pipe(Effect.as(HttpServerResponse.text("tea")))
        },
        get: () => Effect.succeed(HttpServerResponse.text("beverage")),
        when: () => Effect.succeed(HttpServerResponse.text("enough")),
        propfind: () => Effect.succeed(HttpServerResponse.text("metadata"))
      })
      const app = yield* HttpRouter.toHttpEffect(HttpRouter.add("*", "/*", appliance))
      const send = (request: HttpClientRequest.HttpClientRequest) =>
        app.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromClientRequest(request)),
          Effect.map(HttpServerResponse.toWeb)
        )

      const discovery = yield* send(Htcpcp.brew(origin, { beverage: "tea", command: "start" }))
      assert.strictEqual(discovery.status, 300)
      assert.deepStrictEqual(yield* Ref.get(calls), [])
      const alternates = Option.getOrThrow(Htcpcp.parseAlternates(discovery.headers.get("alternates")!))
      const selection = alternates.find((variant) => variant.beverage === "tea")!
      const tea = new URL(selection.uri, origin)
      const start = yield* send(Htcpcp.brew(tea, { beverage: "tea", command: "start", acceptAdditions: "Stevia" }))
      assert.strictEqual(yield* Effect.promise(() => start.text()), "tea")
      yield* send(Htcpcp.brew(tea, { beverage: "tea", command: "stop", method: "POST" }))
      const coffee = yield* send(Htcpcp.brew(origin, { beverage: "coffee", command: "start" }))
      assert.strictEqual(yield* Effect.promise(() => coffee.text()), "coffee")
      assert.strictEqual(coffee.headers.get("alternates"), discovery.headers.get("alternates"))
      assert.deepStrictEqual(yield* Ref.get(calls), ["start /earl-grey stevia", "stop /earl-grey ", "start /"])

      for (
        const [request, body] of [
          [HttpClientRequest.get(origin), "beverage"],
          [Htcpcp.when(origin), "enough"],
          [Htcpcp.propfind(origin), "metadata"]
        ] as const
      ) {
        const response = yield* send(request)
        assert.strictEqual(yield* Effect.promise(() => response.text()), body)
      }
    }))

  it.effect("distinguishes protocol failures and respects a caller's body limit", () =>
    Effect.gen(function*() {
      const appliance = Htcpcp.makeHandler({
        teas: {
          "/plain": ({ additions }) =>
            Effect.succeed(
              additions.some((addition) => addition.name === "milk")
                ? HttpServerResponse.empty({ status: 403 })
                : Htcpcp.additionsNotAcceptable(["Sugar"])
            )
        },
        get: () => Effect.succeed(Htcpcp.additionsNotAcceptable(["Sugar"]))
      })
      const app = yield* toWeb(HttpRouter.add("*", "/*", appliance))
      const send = (request: Request) => Effect.promise(() => app.handler(request))
      const teapot = yield* send(
        yield* webRequest(Htcpcp.brew(origin, { beverage: "coffee", command: "start", method: "POST" }))
      )
      assert.strictEqual(teapot.status, 418)
      assert.strictEqual(teapot.statusText, "I'm a teapot")
      assert.isTrue(teapot.headers.has("alternates"))

      const plain = `${origin}/plain`
      const unacceptable = yield* send(
        yield* webRequest(
          Htcpcp.brew(plain, { beverage: "tea", command: "start", method: "POST", acceptAdditions: "Chocolate" })
        )
      )
      assert.strictEqual(unacceptable.status, 406)
      assert.strictEqual(yield* Effect.promise(() => unacceptable.text()), "[\"Sugar\"]")
      const head = yield* send(new Request(plain, { method: "HEAD" }))
      assert.strictEqual(head.status, 406)
      assert.strictEqual(yield* Effect.promise(() => head.text()), "")

      const forbidden = yield* send(
        yield* webRequest(
          Htcpcp.brew(plain, { beverage: "tea", command: "start", method: "POST", acceptAdditions: "Milk" })
        )
      )
      assert.strictEqual(forbidden.status, 403)
      for (
        const [path, headers, body, status] of [
          ["/other", { "content-type": "message/teapot" }, "start", 404],
          ["/plain", { "content-type": "text/plain" }, "start", 415],
          ["/plain", { "content-type": "message/teapot", "accept-additions": "Sugar;q=2" }, "start", 400],
          ["/plain", { "content-type": "message/teapot" }, "other", 400],
          ["/plain", { "content-type": "message/teapot" }, "start now", 413]
        ] as const
      ) {
        const request = new Request(`${origin}${path}`, { method: "POST", headers, body })
        assert.strictEqual((yield* send(request)).status, status)
      }

      const request = HttpServerRequest.fromWeb(
        new Request(plain, {
          method: "POST",
          headers: { "content-type": "message/teapot" },
          body: "stop"
        })
      )
      const error = yield* Effect.flip(
        Effect.provideService(appliance(request), HttpServerRequest.MaxBodySize, ByteSize.bytes(3))
      )
      assert.strictEqual(error.reason._tag, "RequestParseError")
    }))

  it.effect("advertises tea varieties at the public path of a mounted appliance", () =>
    Effect.gen(function*() {
      const appliance = Htcpcp.makeHandler({
        teas: { "/darjeeling": () => Effect.succeed(HttpServerResponse.text("Darjeeling")) }
      })
      const app = yield* toWeb(HttpRouter.use((router) => router.prefixed("/pot").add("*", "/*", appliance)))
      const send = (url: string | URL) =>
        Effect.flatMap(
          webRequest(Htcpcp.brew(url, { beverage: "tea", command: "start", method: "POST" })),
          (request) => Effect.promise(() => app.handler(request))
        )

      for (const path of ["/pot", "/pot/"]) {
        const url = origin + path
        const discovery = yield* send(url)
        assert.strictEqual(discovery.status, 300)
        const variants = Option.getOrThrow(Htcpcp.parseAlternates(discovery.headers.get("alternates")!))
        const response = yield* send(new URL(variants[0].uri, url))
        assert.strictEqual(
          yield* Effect.promise(() => response.text()),
          "Darjeeling"
        )
      }
    }))

  it.effect("returns 405 with configured Allow methods and executes HttpClient HTCPCP helpers", () =>
    Effect.gen(function*() {
      const appliance = Htcpcp.makeHandler({
        get: () => Effect.succeed(HttpServerResponse.text("ok")),
        when: () => Effect.succeed(HttpServerResponse.empty({ status: 204 }))
      })
      const app = yield* HttpRouter.toHttpEffect(HttpRouter.add("*", "/*", appliance))
      const client = HttpClient.make((request) =>
        app.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromClientRequest(request)),
          Effect.map((response) => HttpClientResponse.fromWeb(request, HttpServerResponse.toWeb(response))),
          Effect.scoped,
          Effect.orDie
        )
      )

      const disallowed = yield* client.del(origin)
      assert.strictEqual(disallowed.status, 405)
      assert.strictEqual(disallowed.headers.allow, "BREW, POST, GET, HEAD, WHEN")

      const whenResponse = yield* HttpClient.when(origin).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.strictEqual(whenResponse.status, 204)

      const propfindResponse = yield* client.propfind(origin)
      assert.strictEqual(propfindResponse.status, 405)

      const custom = HttpClientRequest.make("REPORT")(origin)
      assert.strictEqual(custom.method, "REPORT")
    }))
})
