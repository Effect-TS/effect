import { Context, Effect, Layer, Schema } from "effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import * as RpcTest from "effect/rpc/RpcTest"
import { describe, expect, it } from "tstyche"

const Ping = Rpc.make("Ping", { success: Schema.String })
const Group = RpcGroup.make(Ping)

class Db extends Context.Service<Db, { readonly value: string }>()("Db") {}

declare const request: HttpServerRequest.HttpServerRequest

describe("RpcServer", () => {
  it("layerHttp handlers can read HttpServerRequest per request", () => {
    const handlers = Group.toLayer({
      Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.headers["user-agent"] ?? "")
    })
    const app = RpcServer.layerHttp({ group: Group, path: "/rpc", protocol: "http", handlers }).pipe(
      Layer.provide(RpcSerialization.layerJson)
    )

    expect<Layer.Services<typeof app>>().type.toBe<
      HttpRouter.HttpRouter | HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
    >()
    HttpRouter.toWebHandler(app)
  })

  it("layerHttp handlers keep other services as layer requirements", () => {
    const handlers = Group.toLayer({
      Ping: () => Effect.map(Db, (db) => db.value)
    })
    const app = RpcServer.layerHttp({ group: Group, path: "/rpc", handlers })

    expect<Layer.Services<typeof app>>().type.toBe<RpcSerialization.RpcSerialization | HttpRouter.HttpRouter | Db>()
  })

  it("toWebHandler rejects handlers that read HttpServerRequest outside HTTP dispatch", () => {
    const handlers = Group.toLayer({
      Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.url)
    })
    const client = Layer.effectDiscard(Effect.flatMap(RpcTest.makeClient(Group), (client) => client.Ping())).pipe(
      Layer.provide(handlers)
    )
    const app = Layer.merge(RpcServer.layerHttp({ group: Group, path: "/rpc", handlers }), client).pipe(
      Layer.provide(RpcSerialization.layerJson)
    )

    expect<Layer.Services<typeof app>>().type.toBe<
      | HttpRouter.HttpRouter
      | HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
      | HttpServerRequest.HttpServerRequest
    >()
    expect(HttpRouter.toWebHandler).type.not.toBeCallableWith(app)
  })

  it("handlers accept an explicitly provided HttpServerRequest", () => {
    const handlers = Group.toLayer({
      Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.url)
    }).pipe(Layer.provide(Layer.succeed(HttpServerRequest.HttpServerRequest, request)))

    expect<Layer.Services<typeof handlers>>().type.toBe<never>()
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

  it("toHttpEffectWebsocket accepts disableFatalDefects", () => {
    void RpcServer.toHttpEffectWebsocket(Group, { disableFatalDefects: true })
  })
})
