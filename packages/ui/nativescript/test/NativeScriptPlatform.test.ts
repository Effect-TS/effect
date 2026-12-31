import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const core = vi.hoisted(() => ({
  isIOS: false,
  isAndroid: false,
  appearance: "light" as "light" | "dark",
  inBackground: false,
  services: new Map<string, unknown>()
}))

vi.mock("@nativescript/core", () => ({
  get isIOS() {
    return core.isIOS
  },
  get isAndroid() {
    return core.isAndroid
  },
  isWindows: undefined,
  isLinux: undefined,
  Device: { os: "iOS", osVersion: "26.1", model: "" },
  Application: {
    systemAppearance: () => core.appearance,
    get inBackground() {
      return core.inBackground
    }
  },
  Utils: {
    android: {
      getApplicationContext: () => ({ getSystemService: (name: string) => core.services.get(name) })
    }
  }
}))

import * as NativeScriptPlatform from "@effect/ui-nativescript/NativeScriptPlatform"
import * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"

const run = <A>(effect: Effect.Effect<A, never, Platform.Services>) =>
  Effect.runPromise(Effect.provide(effect, NativeScriptPlatform.layer))

describe("NativeScriptPlatform", { concurrent: false }, () => {
  beforeEach(() => {
    core.isIOS = false
    core.isAndroid = false
    core.appearance = "light"
    core.inBackground = false
    core.services.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("plays UIKit feedback and uses UIPasteboard on iOS", async () => {
    core.isIOS = true
    const calls: Array<string> = []
    const pasteboard = { string: null as string | null }
    vi.stubGlobal("UISelectionFeedbackGenerator", { new: () => ({ selectionChanged: () => calls.push("selection") }) })
    vi.stubGlobal("UIImpactFeedbackGenerator", {
      alloc: () => ({ initWithStyle: (style: number) => ({ impactOccurred: () => calls.push(`impact:${style}`) }) })
    })
    vi.stubGlobal("UINotificationFeedbackGenerator", {
      new: () => ({ notificationOccurred: (type: number) => calls.push(`notify:${type}`) })
    })
    vi.stubGlobal("UIPasteboard", { generalPasteboard: pasteboard })

    const result = await run(Effect.gen(function*() {
      const haptics = yield* Platform.Haptics
      for (const style of ["tick", "tap", "thud", "success", "warning", "error"] as const) {
        yield* haptics.trigger(style)
      }
      const clipboard = yield* Platform.Clipboard
      const empty = yield* clipboard.read
      yield* clipboard.copy("hello")
      return { empty, read: yield* clipboard.read, info: (yield* Platform.DeviceInfo).info }
    }))

    expect(calls).toEqual(["selection", "impact:0", "impact:1", "notify:0", "notify:1", "notify:2"])
    expect(pasteboard.string).toBe("hello")
    expect(result).toEqual({
      empty: "",
      read: "hello",
      info: { platform: "ios", host: "mason", osVersion: "iOS 26.1", model: "iPhone (MasonHost)", isNative: true }
    })
  })

  it("vibrates and uses ClipboardManager on Android", async () => {
    core.isAndroid = true
    const vibrations: Array<unknown> = []
    let clip: { readonly text: string } | null = null
    core.services.set("vibrator", { hasVibrator: () => true, vibrate: (effect: unknown) => vibrations.push(effect) })
    core.services.set("clipboard", {
      setPrimaryClip: (value: { readonly text: string }) => {
        clip = value
      },
      getPrimaryClip: () => clip && { getItemAt: () => ({ getText: () => clip!.text }) }
    })
    vi.stubGlobal("android", {
      content: {
        Context: { VIBRATOR_SERVICE: "vibrator", CLIPBOARD_SERVICE: "clipboard", INPUT_METHOD_SERVICE: "input" },
        ClipData: { newPlainText: (_label: string, text: string) => ({ text }) }
      },
      os: { VibrationEffect: { createOneShot: (ms: number, amplitude: number) => [ms, amplitude] } }
    })

    const read = await run(Effect.gen(function*() {
      yield* (yield* Platform.Haptics).tap
      const clipboard = yield* Platform.Clipboard
      yield* clipboard.copy("from android")
      return yield* clipboard.read
    }))

    expect(vibrations).toEqual([[12, 80]])
    expect(read).toBe("from android")
  })

  it("reads appearance and state from Application", async () => {
    core.appearance = "dark"
    core.inBackground = true
    const result = await run(Effect.gen(function*() {
      const lifecycle = yield* Platform.AppLifecycle
      return [yield* lifecycle.appearance, yield* lifecycle.state]
    }))
    expect(result).toEqual(["dark", "background"])
  })

  it("writes the WinRT clipboard on Windows", async () => {
    const written: Array<string> = []
    vi.stubGlobal("isWindows", true)
    vi.stubGlobal("Windows", {
      ApplicationModel: {
        DataTransfer: {
          DataPackage: class {
            text = ""
            SetText(text: string) {
              this.text = text
            }
          },
          Clipboard: { SetContent: (data: { readonly text: string }) => written.push(data.text) }
        }
      }
    })
    const result = await run(Effect.gen(function*() {
      const clipboard = yield* Platform.Clipboard
      yield* clipboard.copy("winrt")
      return { read: yield* clipboard.read, platform: (yield* Platform.DeviceInfo).info.platform }
    }))
    expect(written).toEqual(["winrt"])
    expect(result).toEqual({ read: "winrt", platform: "windows" })
  })

  it("keeps the last copied text on other runtimes", async () => {
    const read = await run(Effect.gen(function*() {
      const clipboard = yield* Platform.Clipboard
      yield* clipboard.copy("desktop")
      return yield* clipboard.read
    }))
    expect(read).toBe("desktop")
  })
})
