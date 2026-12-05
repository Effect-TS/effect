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
 * The view name: `apple` on iOS and macOS, a plain view on Android.
 *
 * @internal
 */
export const appleView = (apple: string) => (_: NativeNode, host: ViewHost) => host.os === "android" ? "RCTView" : apple

/**
 * Renders children on Android only, where they are the fallback.
 *
 * @internal
 */
export const android = (host: ViewHost) => host.os === "android"

const shown = /* @__PURE__ */ new WeakMap<NativeNode, unknown>()

/**
 * Records the value native shows after a user edit.
 *
 * @internal
 */
export const edited = (n: NativeNode, value: unknown) => shown.set(n, value)

/**
 * Sends `command` with `value` when the app rejected the user's edit. Fabric
 * sees no prop change then, so native would keep showing the edit.
 *
 * @internal
 */
export const restore = (n: NativeNode, value: unknown, host: ViewHost, command: string) => {
  if (shown.has(n) && shown.get(n) !== value) host.command(n, command, [value])
  shown.delete(n)
}
