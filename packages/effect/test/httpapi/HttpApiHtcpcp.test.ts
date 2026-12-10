import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import { Htcpcp, HttpServer } from "effect/http"
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiHtcpcp,
  HttpApiSchema,
  HttpApiTest,
  OpenApi
} from "effect/http-api"

const Api = HttpApi.make("Appliance").add(
  HttpApiGroup.make("pot").add(
    HttpApiHtcpcp.root("BREW")("brew"),
    HttpApiHtcpcp.root("POST")("post"),
    HttpApiEndpoint.brew("variety", "/:variety", {
      ...HttpApiHtcpcp.brewOptions,
      params: { variety: Schema.Literal("darjeeling") }
    }),
    HttpApiEndpoint.get("get", "/", { success: Schema.String }),
    HttpApiEndpoint.propfind("metadata", "/", { success: Schema.String }),
    HttpApiEndpoint.when("when", "/")
  )
)

const alternates = "{\"/\" 1 {type message/coffeepot}}, {\"/darjeeling\" 1 {type message/teapot}}"
const root = ({ payload }: {
  readonly payload: { readonly beverage: "coffee" | "tea" }
}) =>
  Effect.succeed(
    payload.beverage === "tea"
      ? { _tag: "TeaDiscovery" as const, headers: { alternates } }
      : HttpApiSchema.withHeaders({ body: undefined, headers: { alternates, safe: "if-user-awake" } })
  )

const Pot = HttpApiBuilder.group(Api, "pot", (handlers) =>
  handlers.handleAll({
    brew: root,
    post: root,
    variety: ({ headers, params, payload }) =>
      headers["accept-additions"] === "Milk"
        ? Effect.fail(["Sugar"])
        : Effect.succeed(HttpApiSchema.withHeaders({
          body: `${payload.command} ${params.variety}`,
          headers: {}
        })),
    get: () => Effect.succeed("beverage"),
    metadata: () => Effect.succeed("metadata"),
    when: () => Effect.void
  }))

describe("HttpApiHtcpcp", () => {
  it.effect("dispatches both media types and the POST fallback with a generated client", () =>
    Effect.gen(function*() {
      const { pot } = yield* HttpApiTest.groups(Api, ["pot"])
      const tea = { headers: {}, payload: { beverage: "tea", command: "start" } } as const
      const discover = { headers: {}, payload: { beverage: "tea" } } as const
      const [discovery, brewResponse] = yield* pot.brew({ ...discover, responseMode: "decoded-and-response" })
      assert.strictEqual(brewResponse.request.headers["content-type"], "message/teapot")
      assert.strictEqual(brewResponse.request.headers["content-length"], "0")
      assert.strictEqual(brewResponse.status, 300)
      const variants = Option.getOrThrow(Htcpcp.parseAlternates(discovery.headers.alternates!))
      const selected = variants.find((variant) => variant.beverage === "tea")!
      assert.strictEqual(selected.uri, "/darjeeling")

      const params = { variety: "darjeeling" } as const
      const start = yield* pot.variety({ ...tea, params })
      assert("body" in start)
      assert.strictEqual(start.body, "start darjeeling")
      const stop = yield* pot.variety({ ...tea, params, payload: { beverage: "tea", command: "stop" } })
      assert("body" in stop)
      assert.strictEqual(stop.body, "stop darjeeling")
      const rejected = yield* pot.variety({ ...tea, params, headers: { "accept-additions": "Milk" } }).pipe(Effect.flip)
      assert.deepStrictEqual(rejected, ["Sugar"])

      const [coffee, coffeeResponse] = yield* pot.brew({
        headers: {},
        payload: { beverage: "coffee", command: "start" },
        responseMode: "decoded-and-response"
      })
      assert.strictEqual(coffeeResponse.status, 204)
      assert.strictEqual(coffee.headers.safe, "if-user-awake")
      assert.strictEqual(coffee.headers.alternates, alternates)
      assert.deepStrictEqual(yield* pot.post(discover), discovery)

      assert.strictEqual(yield* pot.get(), "beverage")
      assert.strictEqual(yield* pot.metadata(), "metadata")
      const when = yield* pot.when({ responseMode: "response-only" })
      assert.strictEqual(when.status, 204)
    }).pipe(Effect.provide([Pot, HttpServer.layerServices])))

  it("describes the extension methods, command media types and discovery response in OpenAPI", () => {
    const spec = OpenApi.fromApi(Api)
    const root = spec.paths["/"]
    const additional = root["x-oai-additionalOperations"]!
    assert.deepStrictEqual(Object.keys(additional).sort(), ["BREW", "PROPFIND", "WHEN"])
    assert.strictEqual(additional.PROPFIND?.operationId, "pot.metadata")
    assert.strictEqual(additional.WHEN?.operationId, "pot.when")
    const brew = additional.BREW!
    assert.deepStrictEqual(Object.keys(brew.requestBody!.content).sort(), ["message/coffeepot", "message/teapot"])
    assert.deepStrictEqual(root.post?.requestBody, brew.requestBody)
    assert.deepStrictEqual(Object.keys(brew.responses["300"].headers!).sort(), ["alternates", "safe"])
    assert.deepStrictEqual(Object.keys(brew.responses["406"].content!), ["application/json"])
    assert.isDefined(spec.paths["/{variety}"]["x-oai-additionalOperations"]?.BREW)
  })
})
