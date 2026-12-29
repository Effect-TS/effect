/**
 * The `Platform` services for tests: in memory, with fixed device and
 * lifecycle values.
 *
 * Imports nothing from NativeScript, so tests run in Node without mocking
 * `@nativescript/core`.
 *
 * **Example** (Checking the haptics an app plays)
 *
 * ```ts
 * import type { Platform } from "@effect/ui-nativescript"
 * import { TestPlatform } from "@effect/ui-nativescript/testing"
 *
 * const haptics: Array<Platform.HapticStyle> = []
 * const layer = TestPlatform.layer({ haptics, appearance: "dark" })
 * // Provide `layer` to the app, then read `haptics`.
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  type AppAppearance,
  AppLifecycle,
  type AppState,
  Clipboard,
  DeviceInfo,
  type DeviceInfoData,
  Haptics,
  type HapticStyle,
  type Services
} from "../Platform.ts"

/**
 * Provides `Haptics`, pushing each style played onto `recorded`.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerHaptics = (recorded: Array<HapticStyle> = []): Layer.Layer<Haptics> =>
  Layer.succeed(Haptics, Haptics.make((style) => Effect.sync(() => recorded.push(style))))

/**
 * Provides `DeviceInfo` for a `test` platform on the `test` host, with
 * `overrides` applied.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerDeviceInfo = (overrides?: Partial<DeviceInfoData> | undefined): Layer.Layer<DeviceInfo> =>
  Layer.succeed(DeviceInfo, {
    info: {
      platform: "test",
      host: "test",
      osVersion: "1.0",
      model: "TestHost",
      isNative: false,
      ...overrides
    }
  })

/**
 * Provides `AppLifecycle` with a fixed appearance and state, `light` and
 * `active` by default.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerAppLifecycle = (initial?: {
  readonly appearance?: AppAppearance | undefined
  readonly state?: AppState | undefined
}): Layer.Layer<AppLifecycle> =>
  Layer.succeed(AppLifecycle, {
    appearance: Effect.succeed(initial?.appearance ?? "light"),
    state: Effect.succeed(initial?.state ?? "active")
  })

/**
 * Provides `Clipboard` in memory, holding `initial` to start. Each layer
 * built has its own clipboard.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerClipboard = (initial = ""): Layer.Layer<Clipboard> =>
  Layer.sync(Clipboard, () => {
    let value = initial
    return {
      copy: (text) =>
        Effect.sync(() => {
          value = text
        }),
      read: Effect.sync(() => value)
    }
  })

/**
 * Provides every `Platform` service for tests.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (options?: {
  readonly haptics?: Array<HapticStyle> | undefined
  readonly device?: Partial<DeviceInfoData> | undefined
  readonly appearance?: AppAppearance | undefined
  readonly state?: AppState | undefined
  readonly clipboard?: string | undefined
}): Layer.Layer<Services> =>
  Layer.mergeAll(
    layerHaptics(options?.haptics),
    layerDeviceInfo(options?.device),
    layerAppLifecycle({ appearance: options?.appearance, state: options?.state }),
    layerClipboard(options?.clipboard)
  )
