import * as NativeScriptDevTools from "@effect/ui-nativescript/NativeScriptDevTools"
import { afterEach, describe, expect, it, vi } from "vitest"

describe("NativeScriptDevTools", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("defaults to the loopback interface on every platform", () => {
    expect(NativeScriptDevTools.defaultServer()).toBe("http://127.0.0.1:4774")
    vi.stubGlobal("__ANDROID__", true)
    expect(NativeScriptDevTools.defaultServer(4775)).toBe("http://127.0.0.1:4775")
  })

  it("builds the log route's WebSocket URL", () => {
    expect(NativeScriptDevTools.logUrl("http://127.0.0.1:4774")).toBe("ws://127.0.0.1:4774/log")
    expect(NativeScriptDevTools.logUrl("https://devtools.test/ignored?x=1")).toBe("wss://devtools.test/log")
    expect(NativeScriptDevTools.logUrl("ws://localhost:4774")).toBe("ws://localhost:4774/log")
    expect(() => NativeScriptDevTools.logUrl("127.0.0.1:4774")).toThrow("Invalid DevTools server")
  })
})
