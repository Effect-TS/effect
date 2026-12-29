/**
 * Linux implementations of the `Platform` services, for apps on
 * `@nativescript/linux` or `@nativescript/linux-napi`.
 *
 * **Details**
 *
 * - `Haptics` does nothing: desktop Linux has no standard haptic API.
 * - `DeviceInfo` reads `/etc/os-release` and the DMI product name where the
 *   runtime has `node:fs`, on the `linux` host.
 * - `AppLifecycle` reports `dark` when `GTK_THEME` names a dark theme, and
 *   always reports `active`.
 * - `Clipboard` writes through GDK's display clipboard. GTK reads the
 *   clipboard asynchronously, so `read` returns the last text this layer
 *   copied. Under `@nativescript/linux-napi` it calls the module
 *   `LinuxHost.run` loaded.
 *
 * **Example** (Providing the services to an app)
 *
 * ```ts
 * import { LinuxHost, LinuxPlatform } from "@effect/ui-nativescript-desktop"
 * import { App } from "./App.ts"
 *
 * await LinuxHost.run(App, {}, { layer: LinuxPlatform.layer })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import { AppLifecycle, Clipboard, DeviceInfo, Haptics } from "@effect/ui-nativescript/Platform"
import type * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { gtkFunction } from "./internal/linuxRuntime.ts"

interface FsLike {
  existsSync(path: string): boolean
  readFileSync(path: string, encoding: "utf8"): string
}

const fileSystem = (): FsLike | undefined => {
  try {
    if (typeof process !== "undefined" && typeof process.getBuiltinModule === "function") {
      return process.getBuiltinModule("node:fs") as FsLike
    }
  } catch {
    // The runtime has no Node.js built-ins.
  }
  return undefined
}

const readFile = (path: string): string | undefined => {
  try {
    const fs = fileSystem()
    return fs?.existsSync(path) ? String(fs.readFileSync(path, "utf8")) : undefined
  } catch {
    return undefined
  }
}

const osRelease = (): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of (readFile("/etc/os-release") ?? "").split("\n")) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line)
    if (match?.[1] && match[2] !== undefined) out[match[1]] = match[2].replace(/^"|"$/g, "")
  }
  return out
}

const isDark = (): boolean => {
  try {
    const theme = typeof process !== "undefined" ? process.env["GTK_THEME"] ?? "" : ""
    return theme.toLowerCase().includes("dark")
  } catch {
    return false
  }
}

/**
 * Provides `Haptics`, which does nothing.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerHaptics: Layer.Layer<Haptics> = Layer.succeed(Haptics, Haptics.make(() => Effect.void))

/**
 * Provides `DeviceInfo` for the `linux` platform on the `linux` host.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerDeviceInfo: Layer.Layer<DeviceInfo> = Layer.sync(DeviceInfo, () => {
  const release = osRelease()
  const versionId = release["VERSION_ID"]
  return {
    info: {
      platform: "linux" as const,
      host: "linux" as const,
      osVersion: release["PRETTY_NAME"] || (versionId ? `Linux ${versionId}` : "Linux"),
      model: readFile("/sys/class/dmi/id/product_name")?.trim() || "Linux PC (GTK4)",
      isNative: true
    }
  }
})

/**
 * Provides `AppLifecycle` from `GTK_THEME`.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerAppLifecycle: Layer.Layer<AppLifecycle> = Layer.succeed(AppLifecycle, {
  appearance: Effect.sync(() => isDark() ? "dark" : "light"),
  state: Effect.succeed("active" as const)
})

/**
 * Provides `Clipboard` with the GDK clipboard. Each layer built has its own
 * record of the last text copied.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerClipboard: Layer.Layer<Clipboard> = Layer.sync(Clipboard, () => {
  let lastCopied = ""
  return {
    copy: (text) =>
      Effect.sync(() => {
        lastCopied = text
        try {
          const display = gtkFunction("gdk_display_get_default")?.()
          const clipboard = display ? gtkFunction("gdk_display_get_clipboard")?.(display) : undefined
          if (clipboard) gtkFunction("gdk_clipboard_set_text")?.(clipboard, text)
        } catch {
          // No Wayland or X11 display is attached.
        }
      }),
    read: Effect.sync(() => lastCopied)
  }
})

/**
 * Provides every `Platform` service with its Linux implementation.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer: Layer.Layer<Platform.Services> = Layer.mergeAll(
  layerHaptics,
  layerDeviceInfo,
  layerAppLifecycle,
  layerClipboard
)
