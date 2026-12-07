/**
 * Re-exports the `ws` package and provides a WebSocket client layer backed by
 * it. `NodeSocket` clients use Node's global `WebSocket` and do not load `ws`.
 *
 * @stability unstable
 * @since 4.1.0
 */
import { WebSocket } from "@effect/platform-node-shared/NodeWS"
import * as Layer from "effect/Layer"
import * as Socket from "effect/socket/Socket"

/**
 * @since 4.1.0
 */
export * from "@effect/platform-node-shared/NodeWS"

// Copies the status of a rejected upgrade onto the handshake error, where
// `Socket.fromWebSocket` reads it. Returning `false` for an unhandled
// "unexpected-response" keeps `ws` aborting the handshake itself.
class StatusWebSocket extends WebSocket {
  #status: number | undefined
  override emit(event: string | symbol, ...args: Array<any>): boolean {
    if (event === "unexpected-response") {
      this.#status = args[1].statusCode
      if (this.listenerCount(event) === 0) return false
    } else if (event === "error" && this.#status !== undefined && args[0] instanceof Error) {
      ;(args[0] as Error & { status?: number }).status = this.#status
    }
    return super.emit(event, ...args)
  }
}

/**
 * Provides a `Socket.WebSocketConstructor` backed by the `ws` package.
 *
 * **Details**
 *
 * Supports handshake headers alongside subprotocols, and pauses reads once
 * buffered frames reach the `Socket.fromWebSocket` `highWaterMark` (64 KiB by
 * default). A rejected upgrade fails with a `SocketOpenError` carrying the
 * HTTP `status`.
 *
 * **Gotchas**
 *
 * `NodeSocket.layerWebSocket` already provides Node's global `WebSocket`, so
 * providing this layer to it has no effect. Use `Socket.layerWebSocket`.
 *
 * **Example** (Connecting with the `ws` package)
 *
 * ```ts
 * import { NodeWS } from "@effect/platform-node"
 * import { Layer } from "effect"
 * import { Socket } from "effect/socket"
 *
 * const SocketLive = Socket.layerWebSocket("ws://localhost:3000").pipe(
 *   Layer.provide(NodeWS.layerWebSocketConstructor)
 * )
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.1.0
 */
export const layerWebSocketConstructor: Layer.Layer<
  Socket.WebSocketConstructor
> = Layer.succeed(Socket.WebSocketConstructor)((url, options) => {
  if (options === undefined || typeof options === "string" || Array.isArray(options)) {
    return new StatusWebSocket(url, options)
  }
  return new StatusWebSocket(url, options.protocols, { headers: options.headers })
})
