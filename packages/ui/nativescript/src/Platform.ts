/**
 * Host-agnostic services for platform capabilities: `Haptics`, `DeviceInfo`,
 * `AppLifecycle` and `Clipboard`, with browser implementations.
 *
 * **Details**
 *
 * The module imports nothing from NativeScript, so shared components, web
 * apps and Node tests can use it. `NativeScriptPlatform` provides the services
 * on iOS and Android, and `TestPlatform` in tests.
 *
 * **Example** (A shared Command that taps)
 *
 * ```ts
 * import { Platform } from "@effect/ui-nativescript"
 * import { Effect } from "effect"
 *
 * const confirm = Effect.gen(function*() {
 *   const haptics = yield* Platform.Haptics
 *   yield* haptics.success
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/**
 * A kind of haptic feedback, from the lightest (`tick`) to `error`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type HapticStyle = "tick" | "tap" | "thud" | "success" | "warning" | "error"

/**
 * Haptic feedback: `trigger` plays a style, and each style has its own
 * Effect.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class Haptics extends Context.Service<
  Haptics,
  {
    readonly trigger: (style: HapticStyle) => Effect.Effect<void>
    readonly tick: Effect.Effect<void>
    readonly tap: Effect.Effect<void>
    readonly thud: Effect.Effect<void>
    readonly success: Effect.Effect<void>
    readonly warning: Effect.Effect<void>
    readonly error: Effect.Effect<void>
  }
>()("@effect/ui-nativescript/Platform/Haptics") {
  /**
   * Builds the service from `trigger`.
   *
   * @since 4.2.0
   */
  static make(trigger: (style: HapticStyle) => Effect.Effect<void>): Haptics["Service"] {
    return {
      trigger,
      tick: trigger("tick"),
      tap: trigger("tap"),
      thud: trigger("thud"),
      success: trigger("success"),
      warning: trigger("warning"),
      error: trigger("error")
    }
  }

  /**
   * Vibrates with `navigator.vibrate` where the browser has it, and does
   * nothing elsewhere or when the browser blocks it.
   *
   * @since 4.2.0
   */
  static readonly layerWeb: Layer.Layer<Haptics> = Layer.succeed(
    Haptics,
    Haptics.make((style) =>
      Effect.sync(() => {
        const nav = typeof navigator !== "undefined" ? navigator : undefined
        if (typeof nav?.vibrate !== "function") return
        try {
          nav.vibrate(webPatterns[style])
        } catch {
          // Browsers may block vibration outside a user gesture.
        }
      })
    )
  )
}

const webPatterns: Record<HapticStyle, number | Array<number>> = {
  tick: 8,
  tap: 12,
  thud: 25,
  success: [15, 30, 25],
  warning: [20, 40, 20],
  error: [30, 30, 30, 30, 30]
}

/**
 * What `DeviceInfo` reports: the platform, the host that renders the app,
 * and the OS and device.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface DeviceInfoData {
  readonly platform: "ios" | "android" | "macos" | "windows" | "linux" | "web" | "test"
  readonly host: "mason" | "nativescript" | "macos" | "windows" | "linux" | "browser" | "test"
  readonly osVersion: string
  readonly model: string
  readonly isNative: boolean
}

/**
 * The device the app runs on.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class DeviceInfo extends Context.Service<
  DeviceInfo,
  {
    readonly info: DeviceInfoData
  }
>()("@effect/ui-nativescript/Platform/DeviceInfo") {
  /**
   * Reports a `web` platform on the `browser` host, with `navigator.platform`
   * as the OS.
   *
   * @since 4.2.0
   */
  static readonly layerWeb: Layer.Layer<DeviceInfo> = Layer.sync(DeviceInfo, () => ({
    info: {
      platform: "web" as const,
      host: "browser" as const,
      osVersion: typeof navigator !== "undefined" ? navigator.platform || "Browser" : "Browser",
      model: "BrowserHost (DOM)",
      isNative: false
    }
  }))
}

/**
 * The system color scheme.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type AppAppearance = "light" | "dark"

/**
 * Whether the app is in the foreground.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type AppState = "active" | "background"

/**
 * Reads the app's appearance and state. Each read returns the current value.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class AppLifecycle extends Context.Service<
  AppLifecycle,
  {
    readonly appearance: Effect.Effect<AppAppearance>
    readonly state: Effect.Effect<AppState>
  }
>()("@effect/ui-nativescript/Platform/AppLifecycle") {
  /**
   * Reads `prefers-color-scheme` and `document.visibilityState`, and reports
   * `light` and `active` where they are missing.
   *
   * @since 4.2.0
   */
  static readonly layerWeb: Layer.Layer<AppLifecycle> = Layer.succeed(AppLifecycle, {
    appearance: Effect.sync(() => {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
      }
      return "light"
    }),
    state: Effect.sync(() => {
      if (typeof document !== "undefined") {
        return document.visibilityState === "hidden" ? "background" : "active"
      }
      return "active"
    })
  })
}

/**
 * The system clipboard, for plain text.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export class Clipboard extends Context.Service<
  Clipboard,
  {
    readonly copy: (text: string) => Effect.Effect<void>
    readonly read: Effect.Effect<string>
  }
>()("@effect/ui-nativescript/Platform/Clipboard") {
  /**
   * Uses `navigator.clipboard`. A denied or missing clipboard copies nothing
   * and reads `""`.
   *
   * @since 4.2.0
   */
  static readonly layerWeb: Layer.Layer<Clipboard> = Layer.succeed(Clipboard, {
    copy: (text) =>
      Effect.promise(async () => {
        try {
          await navigator.clipboard?.writeText(text)
        } catch {
          // Non-secure contexts deny clipboard access.
        }
      }),
    read: Effect.promise(async () => {
      try {
        return (await navigator.clipboard?.readText()) ?? ""
      } catch {
        return ""
      }
    })
  })
}

/**
 * Every service this module defines.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Services = Haptics | DeviceInfo | AppLifecycle | Clipboard

/**
 * Provides every service with its browser implementation.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerWeb: Layer.Layer<Services> = Layer.mergeAll(
  Haptics.layerWeb,
  DeviceInfo.layerWeb,
  AppLifecycle.layerWeb,
  Clipboard.layerWeb
)
