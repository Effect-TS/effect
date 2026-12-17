import { Effect, Layer, Schema } from "effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import { describe, expect, it } from "tstyche"

const Ping = Rpc.make("Ping", { success: Schema.String })
const Group = RpcGroup.make(Ping)

describe("RpcServer", () => {
  it("toWebHandler accepts HTTP RPC handlers that read HttpServerRequest", () => {
    const handlers = Group.toLayer({
      Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.headers["user-agent"] ?? "")
    })
    const app = RpcServer.layerHttp({ group: Group, path: "/rpc", protocol: "http" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson)
    )

    HttpRouter.toWebHandler(app)
  })

  it("toWebHandler rejects HTTP RPC handlers that read HttpServerRequest during construction", () => {
    const handlers = Group.toLayer(Effect.map(HttpServerRequest.HttpServerRequest, (request) => ({
      Ping: () => Effect.succeed(request.url)
    })))
    const app = RpcServer.layerHttp({ group: Group, path: "/rpc", protocol: "http" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson)
    )

    expect(HttpRouter.toWebHandler).type.not.toBeCallableWith(app)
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
