import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  widthDIPs: 390,
  heightDIPs: 844,
  appearance: "light" as "light" | "dark",
  handlers: new Map<string, Set<(...args: Array<any>) => void>>()
}))

vi.mock("@nativescript/core", () => ({
  Application: {
    systemAppearance: () => state.appearance,
    systemAppearanceChangedEvent: "systemAppearanceChanged",
    orientationChangedEvent: "orientationChanged",
    resumeEvent: "resume",
    suspendEvent: "suspend",
    on: vi.fn((event: string, fn: (...args: Array<any>) => void) => {
      let set = state.handlers.get(event)
      if (!set) {
        set = new Set()
        state.handlers.set(event, set)
      }
      set.add(fn)
    }),
    off: vi.fn((event: string, fn: (...args: Array<any>) => void) => {
      state.handlers.get(event)?.delete(fn)
    })
  },
  Screen: {
    get mainScreen() {
      return { widthDIPs: state.widthDIPs, heightDIPs: state.heightDIPs }
    }
  }
}))

import { makeNativeMediaQueries } from "@effect/ui-nativescript/internal/services"

describe("makeNativeMediaQueries", { concurrent: false }, () => {
  beforeEach(() => {
    state.widthDIPs = 390
    state.heightDIPs = 844
    state.appearance = "light"
    state.handlers.clear()
  })

  it("evaluates classic min/max width & height queries with px, rem, and em", () => {
    const mq = makeNativeMediaQueries()

    expect(mq.matches("(min-width: 768px)")).toBe(false)
    expect(mq.matches("(max-width: 768px)")).toBe(true)
    expect(mq.matches("(min-width: 48rem)")).toBe(false)
    expect(mq.matches("(max-width: 48rem)")).toBe(true)
    expect(mq.matches("(min-width: 20em)")).toBe(true)
    expect(mq.matches("(min-height: 50rem)")).toBe(true)

    state.widthDIPs = 1024
    expect(mq.matches("(min-width: 48rem)")).toBe(true)
    expect(mq.matches("(max-width: 63.99rem)")).toBe(false)
  })

  it("evaluates CSS Media Queries Level 4 range syntax (single, reversed, and double-bounded)", () => {
    const mq = makeNativeMediaQueries()

    // iPhone portrait (390 x 844)
    expect(mq.matches("(width >= 768px)")).toBe(false)
    expect(mq.matches("(width < 768px)")).toBe(true)
    expect(mq.matches("(width >= 48rem)")).toBe(false)
    expect(mq.matches("(width < 48rem)")).toBe(true)
    expect(mq.matches("(48rem <= width)")).toBe(false)
    expect(mq.matches("(400px > width)")).toBe(true)
    expect(mq.matches("(width = 390px)")).toBe(true)
    expect(mq.matches("(height >= 800px)")).toBe(true)

    // Double-bounded ranges
    expect(mq.matches("(300px <= width < 48rem)")).toBe(true)
    expect(mq.matches("(48rem <= width < 64rem)")).toBe(false)

    state.widthDIPs = 800
    expect(mq.matches("(48rem <= width < 64rem)")).toBe(true)
    expect(mq.matches("(width >= 48rem)")).toBe(true)
  })

  it("evaluates compound `and`, `not`, media types, and comma-separated clauses", () => {
    const mq = makeNativeMediaQueries()

    expect(mq.matches("screen and (width >= 320px) and (width < 48rem)")).toBe(true)
    expect(mq.matches("(min-width: 48rem) and (max-width: 64rem)")).toBe(false)
    expect(mq.matches("not (width >= 48rem)")).toBe(true)
    expect(mq.matches("(width >= 48rem), (orientation: portrait)")).toBe(true)
    expect(mq.matches("print")).toBe(false)
  })

  it("evaluates prefers-color-scheme and orientation and returns undefined for unknown features", () => {
    const mq = makeNativeMediaQueries()

    expect(mq.matches("(prefers-color-scheme: dark)")).toBe(false)
    expect(mq.matches("(prefers-color-scheme: light)")).toBe(true)
    expect(mq.matches("(orientation: portrait)")).toBe(true)
    expect(mq.matches("(orientation: landscape)")).toBe(false)
    expect(mq.matches("(hover: hover)")).toBe(false)
    expect(mq.matches("(scripting: enabled)")).toBeUndefined()
  })

  it("notifies listeners on orientation and appearance changes", () => {
    const mq = makeNativeMediaQueries()
    const widthEvents: Array<boolean> = []
    const heightEvents: Array<boolean> = []
    const darkEvents: Array<boolean> = []

    const stopW = mq.listen("(width >= 48rem)", (m) => widthEvents.push(m))
    const stopH = mq.listen("(height < 500px)", (m) => heightEvents.push(m))
    const stopD = mq.listen("(prefers-color-scheme: dark)", (m) => darkEvents.push(m))

    state.widthDIPs = 844
    state.heightDIPs = 390
    for (const fn of state.handlers.get("orientationChanged") ?? []) fn()

    for (const fn of state.handlers.get("systemAppearanceChanged") ?? []) {
      fn({ newValue: "dark" })
    }

    expect(widthEvents).toEqual([true])
    expect(heightEvents).toEqual([true])
    expect(darkEvents).toEqual([true])

    stopW()
    stopH()
    stopD()
    expect(state.handlers.get("orientationChanged")?.size ?? 0).toBe(0)
    expect(state.handlers.get("systemAppearanceChanged")?.size ?? 0).toBe(0)
  })
})
