import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Queue, Redacted } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Redis, UpstashRedis } from "effect/persistence"

const requests: Array<{ readonly url: string; readonly authorization: string | undefined; readonly body: unknown }> = []

const MockHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.sync(() => {
      if (request.url.endsWith("/subscribe/chat")) {
        return HttpClientResponse.fromWeb(
          request,
          new Response("data: subscribe,chat,1\n\ndata: message,chat,hello, world\n\n", {
            headers: { "content-type": "text/event-stream" }
          })
        )
      }
      const body = JSON.parse(new TextDecoder().decode((request.body as any).body))
      requests.push({ url: request.url, authorization: request.headers.authorization, body })
      const response = body[0] === "GET"
        ? Response.json({ error: "ERR wrong type" }, { status: 400 })
        : Response.json({ result: body[0] === "SCRIPT" ? "sha" : "ok" })
      return HttpClientResponse.fromWeb(request, response)
    })
  )
)

const UpstashRedisLayer = UpstashRedis.layer({ url: "https://example.upstash.io", token: Redacted.make("token") }).pipe(
  Layer.provide(MockHttpClient)
)

describe("UpstashRedis", () => {
  it.effect("sends commands to the REST API", () =>
    Effect.gen(function*() {
      const redis = yield* Redis.Redis

      const result = yield* redis.eval(
        Redis.script((key: string) => [key], { lua: "return KEYS[1]", numberOfKeys: 1 }).withReturnType<string>()
      )("key")
      assert.strictEqual(result, "ok")
      assert.deepStrictEqual(requests, [
        {
          url: "https://example.upstash.io",
          authorization: "Bearer token",
          body: ["SCRIPT", "LOAD", "return KEYS[1]"]
        },
        { url: "https://example.upstash.io", authorization: "Bearer token", body: ["EVALSHA", "sha", "1", "key"] }
      ])

      const error = yield* redis.send("GET", "key").pipe(Effect.flip)
      assert.strictEqual(String(error.cause), "Error: ERR wrong type")
    }).pipe(Effect.provide(UpstashRedisLayer)))

  it.effect("subscribes over server-sent events", () =>
    Effect.gen(function*() {
      const redis = yield* Redis.Redis
      const subscription = yield* redis.subscribe("chat")

      assert.deepStrictEqual(yield* Queue.take(subscription), { channel: "chat", message: "hello, world" })
      const error = yield* Queue.take(subscription).pipe(Effect.flip)
      assert.strictEqual(String(error.cause), "Error: Upstash Redis subscription closed")
    }).pipe(Effect.scoped, Effect.provide(UpstashRedisLayer)))
})
