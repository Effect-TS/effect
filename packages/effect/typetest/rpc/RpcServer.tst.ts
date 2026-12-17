import { Context, Effect, Layer, Schema } from "effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import { describe, expect, it } from "tstyche"

const Ping = Rpc.make("Ping", { success: Schema.String })
const Group = RpcGroup.make(Ping)

class Db extends Context.Service<Db, { readonly value: string }>()("Db") {}
class Config extends Context.Service<Config, { readonly value: string }>()("Config") {}

declare const request: HttpServerRequest.HttpServerRequest
declare const enabled: boolean

describe("RpcServer", () => {
  it("layerHttp handlers can read HttpServerRequest per request", () => {
    const app = RpcServer.layerHttp({
      group: Group,
      path: "/rpc",
      protocol: "http",
      handlers: {
        Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.headers["user-agent"] ?? "")
      }
    }).pipe(Layer.provide(RpcSerialization.layerJson))

    expect<Layer.Services<typeof app>>().type.toBe<
      HttpRouter.HttpRouter | HttpRouter.Request<"Requires", HttpServerRequest.HttpServerRequest>
    >()
    HttpRouter.toWebHandler(app)
  })

  it("layerHttp handlers keep other services as layer requirements", () => {
    const app = RpcServer.layerHttp({
      group: Group,
      path: "/rpc",
      handlers: Effect.gen(function*() {
        const db = yield* Db
        return Group.of({
          Ping: () => Effect.map(Config, (config) => db.value + config.value)
        })
      })
    })

    expect<Layer.Services<typeof app>>().type.toBe<
      RpcSerialization.RpcSerialization | HttpRouter.HttpRouter | Db | Config
    >()
  })

  it("layerHttp handlers keep HttpServerRequest read while building as a requirement", () => {
    const app = RpcServer.layerHttp({
      group: Group,
      path: "/rpc",
      protocol: "http",
      handlers: Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        return Group.of({ Ping: () => Effect.succeed(request.url) })
      })
    }).pipe(Layer.provide(RpcSerialization.layerJson))

    expect<Layer.Services<typeof app>>().type.toBe<HttpRouter.HttpRouter | HttpServerRequest.HttpServerRequest>()
    expect(HttpRouter.toWebHandler).type.not.toBeCallableWith(app)
  })

  it("layerHttp rejects handlers that may be undefined", () => {
    const handlers = Group.of({ Ping: () => Effect.succeed("") })

    expect(RpcServer.layerHttp).type.not.toBeCallableWith({
      group: Group,
      path: "/rpc",
      handlers: enabled ? handlers : undefined
    })
  })

  it("layerHttp rejects handlers with the wrong success type", () => {
    expect(RpcServer.layerHttp).type.not.toBeCallableWith({
      group: Group,
      path: "/rpc",
      handlers: { Ping: () => Effect.succeed(1) }
    })
  })

  it("toWebHandler rejects provided handler layers that read HttpServerRequest", () => {
    const handlers = Group.toLayer({
      Ping: () => Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.url)
    })
    const app = RpcServer.layerHttp({ group: Group, path: "/rpc", protocol: "http" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson)
    )

    expect<Layer.Services<typeof app>>().type.toBe<HttpRouter.HttpRouter | HttpServerRequest.HttpServerRequest>()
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
