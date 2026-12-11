// Imported by module, not through the testing barrel, to show that neither
// loads NativeScript.
import * as Platform from "@effect/ui-nativescript/Platform"
import * as TestPlatform from "@effect/ui-nativescript/testing/TestPlatform"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it, vi } from "vitest"

const readAll = Effect.gen(function*() {
  const haptics = yield* Platform.Haptics
  const device = yield* Platform.DeviceInfo
  const lifecycle = yield* Platform.AppLifecycle
  const clipboard = yield* Platform.Clipboard
  yield* haptics.tap
  yield* haptics.trigger("error")
  const before = yield* clipboard.read
  yield* clipboard.copy("copied")
  return {
    info: device.info,
    appearance: yield* lifecycle.appearance,
    state: yield* lifecycle.state,
    before,
    after: yield* clipboard.read
  }
})

describe("Platform", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("TestPlatform records haptics and holds the given values", async () => {
    const haptics: Array<Platform.HapticStyle> = []
    const result = await Effect.runPromise(
      readAll.pipe(
        Effect.provide(
          TestPlatform.layer({
            haptics,
            device: { host: "nativescript", model: "Pixel" },
            appearance: "dark",
            clipboard: "seed"
          })
        )
      )
    )
    expect(haptics).toEqual(["tap", "error"])
    expect(result).toEqual({
      info: { platform: "test", host: "nativescript", osVersion: "1.0", model: "Pixel", isNative: false },
      appearance: "dark",
      state: "active",
      before: "seed",
      after: "copied"
    })
  })

  it("Haptics.make gives each style its own Effect", async () => {
    const played: Array<Platform.HapticStyle> = []
    const haptics = Platform.Haptics.make((style) => Effect.sync(() => played.push(style)))
    await Effect.runPromise(
      Effect.all([haptics.tick, haptics.tap, haptics.thud, haptics.success, haptics.warning, haptics.error])
    )
    expect(played).toEqual(["tick", "tap", "thud", "success", "warning", "error"])
  })

  it("layerWeb uses the browser APIs that exist", async () => {
    const vibrate = vi.fn()
    let text = ""
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      vibrate,
      clipboard: {
        writeText: async (value: string) => {
          text = value
        },
        readText: async () => text
      }
    })
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) })
    vi.stubGlobal("document", { visibilityState: "hidden" })

    const result = await Effect.runPromise(readAll.pipe(Effect.provide(Platform.layerWeb)))
    expect(vibrate.mock.calls).toEqual([[12], [[30, 30, 30, 30, 30]]])
    expect(result).toEqual({
      info: { platform: "web", host: "browser", osVersion: "MacIntel", model: "BrowserHost (DOM)", isNative: false },
      appearance: "dark",
      state: "background",
      before: "",
      after: "copied"
    })
  })

  it("layerWeb falls back where the browser APIs are missing", async () => {
    vi.stubGlobal("navigator", undefined)
    vi.stubGlobal("window", undefined)
    vi.stubGlobal("document", undefined)
    const result = await Effect.runPromise(readAll.pipe(Effect.provide(Platform.layerWeb)))
    expect(result).toMatchObject({ appearance: "light", state: "active", before: "", after: "" })
    expect(result.info.osVersion).toBe("Browser")
  })
})
