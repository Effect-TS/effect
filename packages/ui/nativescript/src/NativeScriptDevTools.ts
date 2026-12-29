/**
 * Sends a NativeScript app's `MessageLog` to an `@effect/ui-devtools`
 * server, to inspect its sessions in the server's page.
 *
 * **Details**
 *
 * {@link layer} streams the log with `MessageLog.socket` to the server's
 * `/log` route, as a `native` session, at `http://127.0.0.1:4774` by
 * default. An Android emulator or device reaches the development machine's
 * loopback only through a forwarded port, so run
 * `adb reverse tcp:4774 tcp:4774` (or the port you pass) first. Don't use the
 * emulator's `10.0.2.2` alias: the server rejects WebSockets whose `Origin`
 * isn't loopback.
 *
 * NativeScript has no global `WebSocket`. Install a polyfill that provides
 * one before the app starts, or provide a `Socket.WebSocketConstructor` to
 * {@link layerWebSocket}. Keep the layer out of release builds.
 *
 * **Example** (Inspecting an app in development)
 *
 * ```ts
 * import { MasonHost, NativeScriptDevTools } from "@effect/ui-nativescript"
 * import { App } from "./App.ts"
 *
 * MasonHost.run(App, {}, { layer: NativeScriptDevTools.layer() })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Layer from "effect/Layer"
import * as Socket from "effect/socket/Socket"
import * as MessageLog from "effect/ui/MessageLog"

/**
 * Options for {@link layer} and {@link layerWebSocket}.
 *
 * **Details**
 *
 * `server` is the server's HTTP or WebSocket origin, defaulting to
 * {@link defaultServer}. `size` is how many entries are kept to replay when
 * the connection opens (1,000 by default), and a Model or message over
 * `maxEntryBytes` is sent as `{ "~truncated": bytes }`. `host` defaults to
 * `"native"`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface DevToolsOptions {
  readonly server?: string | undefined
  readonly host?: MessageLog.WireHost | undefined
  readonly size?: number | undefined
  readonly maxEntryBytes?: number | undefined
}

/**
 * The DevTools server on the loopback interface, `http://127.0.0.1:<port>`.
 * On Android, forward the port with `adb reverse tcp:<port> tcp:<port>`.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const defaultServer = (port = 4774): string => `http://127.0.0.1:${port}`

/**
 * The WebSocket URL of `server`'s log route.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const logUrl = (server: string): string => {
  const match = /^(?:http|ws)(s?):\/\/([^/?#]+)/i.exec(server)
  if (match === null) throw new TypeError(`Invalid DevTools server: ${server}`)
  return `ws${match[1]}://${match[2]}/log`
}

/**
 * Provides a `MessageLog` that streams to a DevTools server through the
 * `Socket.WebSocketConstructor` you provide.
 *
 * **Details**
 *
 * Entries are kept for replay, so the server can start after the app. A
 * lost connection is retried with backoff.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerWebSocket = (
  options?: DevToolsOptions | undefined
): Layer.Layer<never, never, Socket.WebSocketConstructor> =>
  MessageLog.socket(logUrl(options?.server ?? defaultServer()), {
    host: options?.host ?? "native",
    buffer: options?.size,
    maxEntryBytes: options?.maxEntryBytes
  })

/**
 * {@link layerWebSocket} with the global `WebSocket`.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (options?: DevToolsOptions | undefined): Layer.Layer<never> =>
  layerWebSocket(options).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
