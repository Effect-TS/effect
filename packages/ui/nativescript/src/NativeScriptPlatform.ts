/**
 * NativeScript implementations of the `Platform` services, calling iOS and
 * Android APIs directly, with no plugins.
 *
 * **Details**
 *
 * - `Haptics` plays `UIFeedbackGenerator` feedback on iOS and a one-shot
 *   `VibrationEffect` on Android, which needs the `VIBRATE` permission.
 * - `DeviceInfo` reads `Device` from `@nativescript/core`.
 * - `AppLifecycle` reads `Application.systemAppearance()` and
 *   `Application.inBackground`.
 * - `Clipboard` uses `UIPasteboard` on iOS and `ClipboardManager` on Android.
 *   On Windows and Linux runtimes it writes through WinRT or GTK 4 and reads
 *   back the last text it copied.
 *
 * **Example** (Providing the services to an app)
 *
 * ```ts
 * import { MasonHost, NativeScriptPlatform } from "@effect/ui-nativescript"
 * import { App } from "./App.ts"
 *
 * MasonHost.run(App, {}, { layer: NativeScriptPlatform.layer })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as core from "@nativescript/core"
import { Application, Device, isAndroid, isIOS, Utils } from "@nativescript/core"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  type AndroidClipboardManagerLike,
  androidKit,
  type AndroidVibratorLike,
  appleKit,
  desktop
} from "./internal/platformKit.ts"
import { AppLifecycle, Clipboard, DeviceInfo, type DeviceInfoData, Haptics, type HapticStyle } from "./Platform.ts"
import type * as Platform from "./Platform.ts"

// Desktop runtimes flag themselves on `@nativescript/core` or globally; the
// iOS and Android builds of core have neither export.
const coreFlag = (name: "isWindows" | "isLinux"): boolean => Boolean((core as Record<string, unknown>)[name])

const isWindows = (): boolean => coreFlag("isWindows") || Boolean(desktop().isWindows)

const isLinux = (): boolean => coreFlag("isLinux") || Boolean(desktop().isLinux)

const resolvePlatform = (): DeviceInfoData["platform"] => {
  if (isIOS) return "ios"
  if (isAndroid) return "android"
  if (isWindows()) return "windows"
  if (isLinux()) return "linux"
  return "ios"
}

const defaultModel = (platform: DeviceInfoData["platform"]): string => {
  switch (platform) {
    case "ios":
      return "iPhone (MasonHost)"
    case "android":
      return "Android (MasonHost)"
    case "windows":
      return "Windows PC (MasonHost)"
    case "linux":
      return "Linux PC (MasonHost)"
    default:
      return "NativeScript (MasonHost)"
  }
}

const applicationContext = () =>
  Utils.android.getApplicationContext() as
    | { getSystemService(name: string): unknown }
    | null
    | undefined

const androidVibrate = (ms: number, amplitude: number): void => {
  try {
    const { android } = androidKit()
    const vibrator = applicationContext()?.getSystemService(
      android.content.Context.VIBRATOR_SERVICE
    ) as AndroidVibratorLike | null | undefined
    if (vibrator?.hasVibrator()) {
      vibrator.vibrate(android.os.VibrationEffect.createOneShot(ms, amplitude))
    }
  } catch {
    // A missing VIBRATE permission or an emulator without a vibrator throws.
  }
}

// UIImpactFeedbackStyle and UINotificationFeedbackType values.
const IMPACT_LIGHT = 0
const IMPACT_MEDIUM = 1
const NOTIFICATION_SUCCESS = 0
const NOTIFICATION_WARNING = 1
const NOTIFICATION_ERROR = 2

interface IosGenerators {
  selection?: { selectionChanged(): void }
  light?: { impactOccurred(): void }
  medium?: { impactOccurred(): void }
  notify?: { notificationOccurred(type: number): void }
}

// Generators are reused so each style doesn't allocate a native object.
const ios: IosGenerators = {}

const androidHaptics: Record<HapticStyle, readonly [ms: number, amplitude: number]> = {
  tick: [8, 40],
  tap: [12, 80],
  thud: [24, 150],
  success: [36, 200],
  warning: [28, 170],
  error: [50, 220]
}

const triggerHaptic = (style: HapticStyle): void => {
  try {
    if (isIOS) {
      const ui = appleKit()
      switch (style) {
        case "tick": {
          const generator = ios.selection ??= ui.UISelectionFeedbackGenerator.new()
          generator.selectionChanged()
          return
        }
        case "tap": {
          const generator = ios.light ??= ui.UIImpactFeedbackGenerator.alloc().initWithStyle(IMPACT_LIGHT)
          generator.impactOccurred()
          return
        }
        case "thud": {
          const generator = ios.medium ??= ui.UIImpactFeedbackGenerator.alloc().initWithStyle(IMPACT_MEDIUM)
          generator.impactOccurred()
          return
        }
        default: {
          const generator = ios.notify ??= ui.UINotificationFeedbackGenerator.new()
          generator.notificationOccurred(
            style === "success" ? NOTIFICATION_SUCCESS : style === "warning" ? NOTIFICATION_WARNING : NOTIFICATION_ERROR
          )
          return
        }
      }
    }
    if (isAndroid) {
      const [ms, amplitude] = androidHaptics[style]
      androidVibrate(ms, amplitude)
    }
  } catch {
    // Simulators have no haptic engine.
  }
}

/**
 * Provides `Haptics` with native feedback.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerHaptics: Layer.Layer<Haptics> = Layer.succeed(
  Haptics,
  Haptics.make((style) => Effect.sync(() => triggerHaptic(style)))
)

/**
 * Provides `DeviceInfo` from NativeScript's `Device`, on the `mason` host.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerDeviceInfo: Layer.Layer<DeviceInfo> = Layer.sync(DeviceInfo, () => {
  const platform = resolvePlatform()
  return {
    info: {
      platform,
      host: "mason" as const,
      osVersion: `${Device.os} ${Device.osVersion}`,
      model: Device.model || defaultModel(platform),
      isNative: true
    }
  }
})

/**
 * Provides `AppLifecycle` from NativeScript's `Application`.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerAppLifecycle: Layer.Layer<AppLifecycle> = Layer.succeed(AppLifecycle, {
  appearance: Effect.sync(() => Application.systemAppearance?.() === "dark" ? "dark" : "light"),
  state: Effect.sync(() => Application.inBackground ? "background" : "active")
})

const androidClipboard = (): AndroidClipboardManagerLike | null | undefined =>
  applicationContext()?.getSystemService(
    androidKit().android.content.Context.CLIPBOARD_SERVICE
  ) as AndroidClipboardManagerLike | null | undefined

const copyDesktop = (text: string): void => {
  const d = desktop()
  if (isWindows()) {
    try {
      const DataTransfer = d.Windows?.ApplicationModel?.DataTransfer
      if (DataTransfer?.DataPackage && DataTransfer.Clipboard) {
        const data = new DataTransfer.DataPackage()
        data.SetText(text)
        DataTransfer.Clipboard.SetContent(data)
      }
    } catch {
      // The WinRT clipboard is unavailable.
    }
  } else if (isLinux()) {
    try {
      const display = d.gdk_display_get_default?.()
      const clipboard = display ? d.gdk_display_get_clipboard?.(display) : undefined
      if (clipboard) d.gdk_clipboard_set_text?.(clipboard, text)
    } catch {
      // The GTK clipboard is unavailable.
    }
  }
}

/**
 * Provides `Clipboard` with the system clipboard.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerClipboard: Layer.Layer<Clipboard> = Layer.sync(Clipboard, () => {
  // WinRT and GTK 4 clipboards are written asynchronously, so `read` returns
  // the last text copied on those runtimes, scoped to this layer.
  let lastDesktopCopy = ""
  return {
    copy: (text) =>
      Effect.sync(() => {
        try {
          if (isIOS) {
            appleKit().UIPasteboard.generalPasteboard.string = text
          } else if (isAndroid) {
            androidClipboard()?.setPrimaryClip(androidKit().android.content.ClipData.newPlainText("text", text))
          } else {
            copyDesktop(text)
            lastDesktopCopy = text
          }
        } catch {
          // Ignore clipboard write errors (e.g. backgrounded Android restrictions).
        }
      }),
    read: Effect.sync(() => {
      try {
        if (isIOS) {
          const board = appleKit().UIPasteboard.generalPasteboard
          if (board.hasStrings === false) return ""
          return board.string ?? ""
        }
        if (isAndroid) {
          const clip = androidClipboard()?.getPrimaryClip()
          if (!clip || (typeof clip.getItemCount === "function" && clip.getItemCount() <= 0)) return ""
          return clip.getItemAt(0)?.getText()?.toString() ?? ""
        }
        return lastDesktopCopy
      } catch {
        return ""
      }
    })
  }
})

/**
 * Provides every `Platform` service with its NativeScript implementation.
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
