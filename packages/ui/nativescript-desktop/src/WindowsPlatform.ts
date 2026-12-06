/**
 * Windows implementations of the `Platform` services, calling WinRT through
 * `@nativescript/windows` or `@nativescript/windows-napi`.
 *
 * **Details**
 *
 * - `Haptics` does nothing: desktop Windows has no haptic motor API.
 * - `DeviceInfo` reads the OS version and the product name from
 *   `Windows.System.Profile`, on the `windows` host.
 * - `AppLifecycle` derives the appearance from the luminance of
 *   `UISettings`' background color, and always reports `active`.
 * - `Clipboard` writes through `Windows.ApplicationModel.DataTransfer`. The
 *   WinRT clipboard reads asynchronously, so `read` returns the last text
 *   this layer copied.
 *
 * **Example** (Providing the services to an app)
 *
 * ```ts
 * import { WindowsHost, WindowsPlatform } from "@effect/ui-nativescript-desktop"
 * import { App } from "./App.ts"
 *
 * await WindowsHost.run(App, {}, { layer: WindowsPlatform.layer })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import { AppLifecycle, Clipboard, DeviceInfo, Haptics } from "@effect/ui-nativescript/Platform"
import type * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { winRoot } from "./internal/windowsRuntime.ts"

const osVersion = (): string => {
  try {
    const raw = winRoot()?.System?.Profile?.AnalyticsInfo?.VersionInfo?.DeviceFamilyVersion
    const version = Number.parseInt(String(raw ?? ""), 10)
    if (!Number.isNaN(version) && version > 0) {
      // DeviceFamilyVersion packs major, minor, build and revision in 16 bits each.
      const major = Math.floor(version / 0x1000000000000) & 0xffff
      const minor = Math.floor(version / 0x100000000) & 0xffff
      const build = Math.floor(version / 0x10000) & 0xffff
      return `Windows ${major}.${minor}.${build}`
    }
  } catch {
    // WinRT is not loaded.
  }
  return "Windows"
}

const model = (): string => {
  try {
    const product = winRoot()?.System?.Profile?.SystemManufacturers?.SystemSupportInfo?.LocalDeviceInfo
      ?.SystemProductName
    if (product) return String(product)
  } catch {
    // WinRT is not loaded.
  }
  return "Windows PC (WinUI / WinRT)"
}

const isDark = (): boolean => {
  try {
    const management = winRoot()?.UI?.ViewManagement
    if (management?.UISettings && management.UIColorType) {
      const background = new management.UISettings().GetColorValue(management.UIColorType.Background)
      if (background && typeof background.R === "number") {
        return 0.2126 * background.R + 0.7152 * background.G + 0.0722 * background.B < 128
      }
    }
  } catch {
    // WinRT is not loaded.
  }
  return false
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
 * Provides `DeviceInfo` for the `windows` platform on the `windows` host.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerDeviceInfo: Layer.Layer<DeviceInfo> = Layer.sync(DeviceInfo, () => ({
  info: {
    platform: "windows" as const,
    host: "windows" as const,
    osVersion: osVersion(),
    model: model(),
    isNative: true
  }
}))

/**
 * Provides `AppLifecycle` from `UISettings`.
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
 * Provides `Clipboard` with the WinRT clipboard. Each layer built has its own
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
          const transfer = winRoot()?.ApplicationModel?.DataTransfer
          if (transfer?.DataPackage && transfer.Clipboard) {
            const data = new transfer.DataPackage()
            data.SetText(text)
            transfer.Clipboard.SetContent(data)
          }
        } catch {
          // The WinRT clipboard needs a UI thread.
        }
      }),
    read: Effect.sync(() => lastCopied)
  }
})

/**
 * Provides every `Platform` service with its Windows implementation.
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
