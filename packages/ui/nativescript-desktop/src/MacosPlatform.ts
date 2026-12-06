/**
 * macOS implementations of the `Platform` services, calling AppKit and
 * Foundation through `@nativescript/macos-node-api`.
 *
 * **Details**
 *
 * - `Haptics` plays `NSHapticFeedbackManager` patterns on a Force Touch
 *   trackpad, and does nothing on a Mac without one.
 * - `DeviceInfo` reads the OS version from `NSProcessInfo`, on the `macos`
 *   host.
 * - `AppLifecycle` reads `NSApp`'s effective appearance and whether it is
 *   active.
 * - `Clipboard` uses the general `NSPasteboard`, for plain text.
 *
 * Provide the layer after the runtime has loaded, as `MacosHost.run` does.
 *
 * **Example** (Providing the services to an app)
 *
 * ```ts
 * import { MacosHost, MacosPlatform } from "@effect/ui-nativescript-desktop"
 * import { App } from "./App.ts"
 *
 * await MacosHost.run(App, {}, { layer: MacosPlatform.layer })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import { AppLifecycle, Clipboard, DeviceInfo, Haptics, type HapticStyle } from "@effect/ui-nativescript/Platform"
import type * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { appKit } from "./internal/macosRuntime.ts"

// NSHapticFeedbackPattern: generic 0, alignment 1, level change 2.
const patterns: Record<HapticStyle, number> = {
  tick: 1,
  tap: 0,
  thud: 2,
  success: 0,
  warning: 0,
  error: 2
}
// NSHapticFeedbackPerformanceTimeNow
const PERFORM_NOW = 1

const PLAIN_TEXT = "public.utf8-plain-text"

const sharedApp = () => {
  const kit = appKit()
  return kit.NSApp ?? kit.NSApplication?.sharedApplication
}

/**
 * Provides `Haptics` with trackpad feedback.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerHaptics: Layer.Layer<Haptics> = Layer.succeed(
  Haptics,
  Haptics.make((style) =>
    Effect.sync(() => {
      try {
        appKit().NSHapticFeedbackManager?.defaultPerformer?.performFeedbackPatternPerformanceTime(
          patterns[style],
          PERFORM_NOW
        )
      } catch {
        // Macs without a Force Touch trackpad have no performer.
      }
    })
  )
)

/**
 * Provides `DeviceInfo` for the `macos` platform on the `macos` host.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerDeviceInfo: Layer.Layer<DeviceInfo> = Layer.sync(DeviceInfo, () => {
  let osVersion = "macOS"
  try {
    const raw = String(appKit().NSProcessInfo?.processInfo?.operatingSystemVersionString ?? "")
    const match = raw.match(/Version\s+([\d.]+)/)
    osVersion = match ? `macOS ${match[1]}` : raw || "macOS"
  } catch {
    // Foundation is not loaded.
  }
  return {
    info: {
      platform: "macos" as const,
      host: "macos" as const,
      osVersion,
      model: "Mac (AppKit)",
      isNative: true
    }
  }
})

/**
 * Provides `AppLifecycle` from `NSApp`.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerAppLifecycle: Layer.Layer<AppLifecycle> = Layer.succeed(AppLifecycle, {
  appearance: Effect.sync(() => {
    try {
      const name = String(sharedApp()?.effectiveAppearance?.name ?? "")
      return name.toLowerCase().includes("dark") ? "dark" : "light"
    } catch {
      return "light"
    }
  }),
  state: Effect.sync(() => {
    try {
      const app = sharedApp()
      return app === undefined || app.isActive ? "active" : "background"
    } catch {
      return "active"
    }
  })
})

/**
 * Provides `Clipboard` with the general pasteboard.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerClipboard: Layer.Layer<Clipboard> = Layer.succeed(Clipboard, {
  copy: (text) =>
    Effect.sync(() => {
      try {
        const pasteboard = appKit().NSPasteboard?.generalPasteboard
        if (!pasteboard) return
        pasteboard.clearContents()
        pasteboard.setStringForType(text, PLAIN_TEXT)
      } catch {
        // AppKit is not loaded.
      }
    }),
  read: Effect.sync(() => {
    try {
      return String(appKit().NSPasteboard?.generalPasteboard?.stringForType(PLAIN_TEXT) ?? "")
    } catch {
      return ""
    }
  })
})

/**
 * Provides every `Platform` service with its macOS implementation.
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
