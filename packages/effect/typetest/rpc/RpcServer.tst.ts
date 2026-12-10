import { Context, Effect, Layer, Schema } from "effect"
import * as HttpRouter from "effect/http/HttpRouter"
import type * as HttpServer from "effect/http/HttpServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import type * as SocketServer from "effect/socket/SocketServer"
import { describe, expect, it } from "tstyche"

const Ping = Rpc.make("Ping", { success: Schema.String })
const Group = RpcGroup.make(Ping)

const Echo = Rpc.make("Echo", { payload: { text: Schema.String }, success: Schema.String })
const EchoGroup = RpcGroup.make(Echo)

class Db extends Context.Service<Db, { readonly value: string }>()("Db") {}
class Config extends Context.Service<Config, { readonly value: string }>()("Config") {}

describe("RpcServer", () => {
  describe("layerHandlersHttp", () => {
    it("lets toWebHandler serve handlers that read HttpServerRequest", () => {
      const handlers = RpcServer.layerHandlersHttp(EchoGroup, {
        Echo: ({ text }) => Effect.map(HttpServerRequest.HttpServerRequest, (request) => text + request.url)
      })
      const app = RpcServer.layerHttp({ group: EchoGroup, path: "/rpc", protocol: "http" }).pipe(
        Layer.provide(handlers),
        Layer.provide(RpcSerialization.layerJson)
      )

      expect(handlers).type.toBe<
        Layer.Layer<
          Rpc.Handler<"Echo">,
          never,
          HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
        >
      >()
      expect<Layer.Services<typeof app>>().type.toBe<
        HttpRouter.HttpRouter | HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
      >()
      expect(HttpRouter.toWebHandler).type.toBeCallableWith(app)
    })

    it("lets handlers read every service the router provides to a route", () => {
      const handlers = RpcServer.layerHandlersHttp(Group, {
        Ping: Effect.fnUntraced(function*() {
          const request = yield* HttpServerRequest.HttpServerRequest
          const route = yield* HttpRouter.RouteContext
          const searchParams = yield* HttpServerRequest.ParsedSearchParams
          return request.url + route.params.tenant + searchParams.page
        })
      })
      const app = RpcServer.layerHttp({ group: Group, path: "/:tenant/rpc", protocol: "http" }).pipe(
        Layer.provide(handlers),
        Layer.provide(RpcSerialization.layerJson)
      )
      const server = HttpRouter.serve(app)

      expect<Layer.Services<typeof handlers>>().type.toBe<
        | HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
        | HttpRouter.Request<"Requires", HttpRouter.RouteContext>
        | HttpRouter.Request<"Requires", HttpServerRequest.ParsedSearchParams>
      >()
      expect<Layer.Services<typeof server>>().type.toBe<HttpServer.HttpServer>()
      expect(HttpRouter.toWebHandler(app).handler).type.toBeCallableWith(new Request("http://localhost/acme/rpc"))
    })

    it("keeps other services as layer requirements", () => {
      const handlers = RpcServer.layerHandlersHttp(
        Group,
        Effect.gen(function*() {
          const db = yield* Db
          return Group.of({
            Ping: () => Effect.map(Config, (config) => db.value + config.value)
          })
        })
      )

      expect<Layer.Services<typeof handlers>>().type.toBe<Db | Config>()
    })

    it("keeps an HttpServerRequest read while building the handlers as a layer requirement", () => {
      const handlers = RpcServer.layerHandlersHttp(
        Group,
        Effect.gen(function*() {
          const request = yield* HttpServerRequest.HttpServerRequest
          return Group.of({ Ping: () => Effect.succeed(request.url) })
        })
      )
      const app = RpcServer.layerHttp({ group: Group, path: "/rpc", protocol: "http" }).pipe(
        Layer.provide(handlers),
        Layer.provide(RpcSerialization.layerJson)
      )

      expect<Layer.Services<typeof handlers>>().type.toBe<HttpServerRequest.HttpServerRequest>()
      expect(HttpRouter.toWebHandler).type.not.toBeCallableWith(app)
    })

    it("leaves the request requirement unresolved for a server without an HttpRouter", () => {
      const handlers = RpcServer.layerHandlersHttp(Group, {
        Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.url)
      })
      const server = RpcServer.layer(Group).pipe(
        Layer.provide(handlers),
        Layer.provide(RpcServer.layerProtocolSocketServer()),
        Layer.provide(RpcSerialization.layerJson)
      )

      expect<Layer.Services<typeof server>>().type.toBe<
        SocketServer.SocketServer | HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
      >()
    })
  })

  it("layerHttp accepts disableFatalDefects", () => {
    RpcServer.layerHttp({
      group: Group,
      path: "/rpc",
      disableFatalDefects: true
    })
  })

  it("toHttpEffect accepts disableFatalDefects", () => {
    void RpcServer.toHttpEffect(Group, { disableFatalDefects: true })
  })

  it("toHttpEffect accepts concurrency", () => {
    void RpcServer.toHttpEffect(Group, { concurrency: 1 })
  })

  it("toHttpEffectWebsocket accepts disableFatalDefects", () => {
    void RpcServer.toHttpEffectWebsocket(Group, { disableFatalDefects: true })
  })

  it("toHttpEffectWebsocket accepts concurrency", () => {
    void RpcServer.toHttpEffectWebsocket(Group, { concurrency: 1 })
  })
})
