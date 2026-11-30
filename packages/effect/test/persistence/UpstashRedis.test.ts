import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Queue, Redacted } from "effect"
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http"
import { Redis, UpstashRedis } from "effect/persistence"

const makeLayer = (respond: (body: ReadonlyArray<string>, url: string) => Response) => {
  const requests: Array<{ readonly authorization: string | undefined; readonly body: ReadonlyArray<string> }> = []
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const body = request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : []
      requests.push({ authorization: request.headers.authorization, body })
      return HttpClientResponse.fromWeb(request, respond(body, request.url))
    })
  )
  const layer = UpstashRedis.layer({ url: "https://example.upstash.io", token: Redacted.make("token") }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client))
  )
  return { layer, requests }
}

describe("UpstashRedis", () => {
  it.effect("reloads and retries scripts when EVALSHA returns NOSCRIPT", () => {
    let evalShaAttempts = 0
    const { layer, requests } = makeLayer((body) => {
      if (body[0] === "SCRIPT") return Response.json({ result: "sha" })
      evalShaAttempts += 1
      return evalShaAttempts === 1
        ? Response.json({ error: "NOSCRIPT No matching script. Please use EVAL." }, { status: 400 })
        : Response.json({ result: "ok" })
    })
    return Effect.gen(function*() {
      const redis = yield* Redis.Redis
      const result = yield* redis.eval(
        Redis.script((key: string) => [key], { lua: "return KEYS[1]", numberOfKeys: 1 }).withReturnType<string>()
      )("key")

      assert.strictEqual(result, "ok")
      assert.deepStrictEqual(requests, [
        { authorization: "Bearer token", body: ["SCRIPT", "LOAD", "return KEYS[1]"] },
        { authorization: "Bearer token", body: ["EVALSHA", "sha", "1", "key"] },
        { authorization: "Bearer token", body: ["SCRIPT", "LOAD", "return KEYS[1]"] },
        { authorization: "Bearer token", body: ["EVALSHA", "sha", "1", "key"] }
      ])
    }).pipe(Effect.provide(layer))
  })

  it.effect("keeps the request out of transport errors", () => {
    const urls: Array<string> = []
    const client = HttpClient.make((request) => {
      urls.push(request.url)
      return Effect.fail(
        new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request }) })
      )
    })
    const layer = UpstashRedis.layer({ url: "https://example.upstash.io/", token: Redacted.make("token") }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client))
    )
    return Effect.gen(function*() {
      const redis = yield* Redis.Redis
      const error = yield* redis.send("SET", "key", "secret").pipe(Effect.flip)

      assert.isFalse(HttpClientError.isHttpClientError(error.cause))
      assert.strictEqual(String(error.cause), "Error: Transport error (POST https://example.upstash.io)")
      assert.deepStrictEqual(urls, ["https://example.upstash.io"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("requires an https URL", () =>
    Effect.gen(function*() {
      const layer = UpstashRedis.layer({ url: "http://example.upstash.io", token: Redacted.make("token") }).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make(() => Effect.never)))
      )
      const exit = yield* Effect.exit(Layer.build(layer).pipe(Effect.scoped))

      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
    }))

  it.effect("subscribes over server-sent events", () => {
    const { layer } = makeLayer((_, url) => {
      assert.strictEqual(url, "https://example.upstash.io/subscribe/chat")
      return new Response("data: subscribe,chat,1\n\ndata: message,chat,hello, world\n\n", {
        headers: { "content-type": "text/event-stream" }
      })
    })
    return Effect.gen(function*() {
      const redis = yield* Redis.Redis
      const subscription = yield* redis.subscribe("chat")

      assert.deepStrictEqual(yield* Queue.take(subscription), { channel: "chat", message: "hello, world" })
      const error = yield* Queue.take(subscription).pipe(Effect.flip)
      assert.strictEqual(String(error.cause), "Error: Upstash Redis subscription closed")
    }).pipe(Effect.provide(layer))
  })
})
