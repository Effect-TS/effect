import * as LinuxHost from "@effect/ui-nativescript-desktop/LinuxHost"
import * as LinuxPlatform from "@effect/ui-nativescript-desktop/LinuxPlatform"
import * as Platform from "@effect/ui-nativescript/Platform"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DesktopDemo, flushMicrotasks } from "./utils/desktopDemo.ts"

describe("LinuxHost", () => {
  it("mounts a component with a GTK style sheet, handles clicks and input, and manages a modal dialog", async () => {
    let css = ""
    let dialogCss = ""
    let opened = 0
    let closed = 0
    const backend: LinuxHost.Backend = {
      mode: "custom",
      renderFrame: (_items, stylesheet) => {
        css = stylesheet
      },
      openDialog: (_dialog, _items, stylesheet) => {
        opened += 1
        dialogCss = stylesheet
        return { id: opened }
      },
      closeDialog: () => {
        closed += 1
      }
    }
    const host = LinuxHost.makeHost({ getViewportWidth: () => 460, getDarkMode: () => true, backend })

    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      yield* LinuxHost.mountEffect(DesktopDemo, {}, host)
      yield* Effect.promise(flushMicrotasks)

      expect(host.items().some((item) => item.text === "Count: 0")).toBe(true)
      expect(host.stylesheet()).toBe(css)
      expect(css).toContain("window.efui-root { background-color: rgba(0, 0, 0, 1);")
      const first = host.items()[0]!
      expect(first.cssClass).toBe("efui-n0")
      expect(first.widgetKey).toBe("div-0")
      expect(css).toContain(first.cssRule)
      expect(first.cssRule).toContain("padding: 16px 16px 16px 16px;")

      host.click(host.items().find((item) => item.node.id === "inc-btn")!.node)
      yield* Effect.promise(flushMicrotasks)
      expect(host.items().some((item) => item.text === "Count: 1")).toBe(true)

      host.input(host.items().find((item) => item.isInput)!.node, "gtk4")
      yield* Effect.promise(flushMicrotasks)
      expect(host.items().find((item) => item.isInput)?.inputValue).toBe("gtk4")

      host.click(host.items().find((item) => item.node.id === "open-dlg-btn")!.node)
      yield* Effect.promise(flushMicrotasks)
      expect(opened).toBe(1)
      expect(dialogCss).toContain(".efui-n0")

      host.dispose()
      expect(closed).toBe(1)
    })))
  })
})

describe("LinuxPlatform", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("provides the Platform services and copies through GDK", async () => {
    vi.stubEnv("GTK_THEME", "Adwaita:dark")
    const copied: Array<string> = []
    vi.stubGlobal("gdk_display_get_default", () => "display")
    vi.stubGlobal("gdk_display_get_clipboard", (display: string) => `${display}-clipboard`)
    vi.stubGlobal("gdk_clipboard_set_text", (clipboard: string, text: string) => copied.push(`${clipboard}:${text}`))

    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const device = yield* Platform.DeviceInfo
        const haptics = yield* Platform.Haptics
        const lifecycle = yield* Platform.AppLifecycle
        const clipboard = yield* Platform.Clipboard
        yield* haptics.tick
        yield* clipboard.copy("linux-gtk4-effect-ui")
        return { info: device.info, read: yield* clipboard.read, appearance: yield* lifecycle.appearance }
      }).pipe(Effect.provide(LinuxPlatform.layer))
    )
    expect(result.info).toMatchObject({ platform: "linux", host: "linux", isNative: true })
    expect(result.read).toBe("linux-gtk4-effect-ui")
    expect(copied).toEqual(["display-clipboard:linux-gtk4-effect-ui"])
    expect(result.appearance).toBe("dark")
  })
})
