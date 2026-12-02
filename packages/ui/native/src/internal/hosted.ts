import type { ViewHost, ViewKind } from "../Native.ts"
import type { NativeNode } from "../NativeHost.ts"

/**
 * Fires the handler a hosted view names in `ctx.emit(name, payload)`.
 *
 * @internal
 */
export const hostedEvents: NonNullable<ViewKind["events"]> = {
  topHostedEvent: (node, event: { name: string; payload: unknown }, host) => host.fire(node, event.name, event.payload)
}

/**
 * A prop setter that sets `name` on iOS and macOS, and ignores the prop on
 * Android.
 *
 * @internal
 */
export const apple = (name: string) => (n: NativeNode, value: unknown, host: ViewHost) => {
  if (host.os !== "android") host.set(n, name, value)
}

/**
 * The view name: `apple` on iOS and macOS, a plain view on Android.
 *
 * @internal
 */
export const appleView = (apple: string) => (_: NativeNode, host: ViewHost) => host.os === "android" ? "RCTView" : apple
