/**
 * Upstash Redis integration backed by the Upstash REST API.
 *
 * This module provides the portable `Redis` service by sending each command
 * as an HTTP request through the `HttpClient` service, so it runs anywhere
 * `fetch` does, including edge and serverless runtimes. The `layer` helper
 * accepts the REST URL and token directly, while `layerConfig` reads them from
 * Effect config.
 *
 * See https://upstash.com/docs/redis/overall/getstarted
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Config from "../Config.ts"
import * as Effect from "../Effect.ts"
import * as Sse from "../encoding/Sse.ts"
import * as Exit from "../Exit.ts"
import * as HttpClient from "../http/HttpClient.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import * as Layer from "../Layer.ts"
import type * as Redacted from "../Redacted.ts"
import * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import * as Redis from "./Redis.ts"

/**
 * Options for connecting to an Upstash Redis database over its REST API.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface UpstashRedisOptions {
  readonly url: string
  readonly token: Redacted.Redacted<string>
}

const make = Effect.fnUntraced(function*(options: UpstashRedisOptions) {
  const client = yield* HttpClient.HttpClient

  const sendWith =
    (client: HttpClient.HttpClient) =>
    <A = unknown>(command: string, ...args: ReadonlyArray<string>): Effect.Effect<A, Redis.RedisError> =>
      HttpClientRequest.post(options.url).pipe(
        HttpClientRequest.bearerToken(options.token),
        HttpClientRequest.bodyJsonUnsafe([command, ...args]),
        client.execute,
        Effect.flatMap((response) => response.json),
        Effect.flatMap((body) => {
          const { error, result } = body as { readonly result?: A; readonly error?: string }
          return error === undefined ? Effect.succeed(result as A) : Effect.fail(new Error(error))
        }),
        Effect.mapError((cause) => new Redis.RedisError({ cause }))
      )

  return yield* Redis.make({
    send: sendWith(client),
    // Each command is its own HTTP request, so a reserved connection is a scope
    // that aborts its pending requests when closed.
    connect: Effect.map(Scope.make(), (scope) => ({
      send: sendWith(client.pipe(
        HttpClient.withScope,
        HttpClient.transformResponse(Effect.provideService(Scope.Scope, scope))
      )),
      close: Scope.close(scope, Exit.void)
    })),
    subscribe: (channel, onMessage) =>
      HttpClientRequest.post(`${options.url}/subscribe/${encodeURIComponent(channel)}`).pipe(
        HttpClientRequest.bearerToken(options.token),
        HttpClientRequest.accept("text/event-stream"),
        HttpClient.filterStatusOk(client).execute,
        Effect.map((response) =>
          response.stream.pipe(
            Stream.decodeText(),
            Stream.pipeThroughChannel(Sse.decode()),
            Stream.runForEach((event) =>
              Effect.sync(() => {
                const prefix = `message,${channel},`
                if (event.data.startsWith(prefix)) {
                  onMessage({ channel, message: event.data.slice(prefix.length) })
                }
              })
            ),
            Effect.andThen(Effect.fail(new Error("Upstash Redis subscription closed"))),
            Effect.mapError((cause) => new Redis.RedisError({ cause }))
          )
        ),
        Effect.mapError((cause) => new Redis.RedisError({ cause }))
      )
  })
})

/**
 * Provides the `Redis` service backed by the Upstash Redis REST API.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer = (
  options: UpstashRedisOptions
): Layer.Layer<Redis.Redis, never, HttpClient.HttpClient> => Layer.effect(Redis.Redis, make(options))

/**
 * Provides the `Redis` service backed by the Upstash Redis REST API, reading
 * the REST URL and token from `Config`.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerConfig = (
  options: Config.Wrap<UpstashRedisOptions>
): Layer.Layer<Redis.Redis, Config.ConfigError, HttpClient.HttpClient> =>
  Layer.effect(
    Redis.Redis,
    Config.unwrap(options).pipe(
      Effect.flatMap(make)
    )
  )
