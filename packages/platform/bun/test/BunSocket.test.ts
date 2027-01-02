import * as BunSocket from "@effect/platform-bun/BunSocket"
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect } from "effect"
import { Socket } from "effect/socket"

describe("BunSocket", () => {
  it.live("completes large client writes using Bun's native WebSocket", () =>
    Effect.gen(function*() {
      const delivered = yield* Deferred.make<number>()
      const frameSize = 1024 * 1024
      const frameCount = 20
      let received = 0
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request, server) {
              if (server.upgrade(request)) return
              return new Response("Expected a WebSocket upgrade", { status: 400 })
            },
            websocket: {
              open(client) {
                client.pause()
                setTimeout(() => client.resume(), 100)
              },
              message(_client, message) {
                received += message.length
                if (received === frameSize * frameCount) {
                  Deferred.doneUnsafe(delivered, Effect.succeed(received))
                }
              }
            }
          })
        ),
        (server) => Effect.promise(() => server.stop(true))
      )
      const socket = yield* Socket.makeWebSocket(`ws://127.0.0.1:${server.port}`)
      yield* socket.reader
      const { write, writeAll } = yield* socket.writer
      const frame = new Uint8Array(frameSize)
      yield* write(frame)
      for (let i = 1; i < frameCount; i += 1) {
        yield* writeAll([frame])
      }
      assert.strictEqual(yield* Deferred.await(delivered), frameSize * frameCount)
    }).pipe(Effect.provide(BunSocket.layerWebSocketConstructor), Effect.timeout("5 seconds")))

  it.live("passes headers and a subprotocol to the opening handshake", () =>
    Effect.gen(function*() {
      const handshake = yield* Deferred.make<{ authorization: string | undefined; protocol: string }>()
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve<{ authorization: string | undefined; protocol: string }>({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request, server) {
              const protocol = request.headers.get("sec-websocket-protocol") ?? ""
              if (
                server.upgrade(request, {
                  headers: { "Sec-WebSocket-Protocol": protocol },
                  data: {
                    authorization: request.headers.get("authorization") ?? undefined,
                    protocol
                  }
                })
              ) return
              return new Response("Expected a WebSocket upgrade", { status: 400 })
            },
            websocket: {
              open(client) {
                Deferred.doneUnsafe(handshake, Effect.succeed(client.data))
              },
              message() {}
            }
          })
        ),
        (server) => Effect.promise(() => server.stop(true))
      )
      const options = {
        protocols: "graphql-transport-ws",
        headers: { Authorization: "Bearer test" }
      }
      const socket = yield* Socket.makeWebSocket(`ws://127.0.0.1:${server.port}`, options)
      yield* socket.reader
      assert.deepStrictEqual(yield* Deferred.await(handshake).pipe(Effect.timeout("1 second")), {
        authorization: "Bearer test",
        protocol: "graphql-transport-ws"
      })
    }).pipe(Effect.provide(BunSocket.layerWebSocketConstructor)))
})
