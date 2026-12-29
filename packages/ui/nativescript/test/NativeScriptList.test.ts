import * as NativeScriptList from "@effect/ui-nativescript/NativeScriptList"
import { describe, expect, it } from "vitest"

const rows = Array.from({ length: 1_000 }, (_, i) => `Row #${i + 1}`)

const make = (keys?: ReadonlyArray<string>) =>
  NativeScriptList.init({
    totalCount: rows.length,
    viewportHeight: 600,
    estimatedItemHeight: 60,
    overscanPx: 180,
    ...(keys !== undefined ? { keys } : {})
  })

describe("NativeScriptList (backed by effect/ui/Virtualizer)", () => {
  it("renders a bounded window with stable keys across 1,000 rows", () => {
    const top = make()
    const first = NativeScriptList.computeWindow(top, rows)
    expect(first.startIndex).toBe(0)
    expect(first.visibleItems.length).toBeLessThan(25)
    expect(first.totalHeight).toBe(60_000)
    expect(first.topSpacerPx).toBe(0)
    expect(first.visibleItems[0]!.key).toBe("vitem-0")

    // Scrolling within the current first/last visible row bounds returns the same Model.
    const nudged = NativeScriptList.scrolled(top, 12)
    expect(NativeScriptList.scrolled(nudged, 24)).toBe(nudged)

    const deep = NativeScriptList.scrolled(top, 30_000)
    const window = NativeScriptList.computeWindow(deep, rows)
    expect(window.startIndex).toBeGreaterThan(480)
    expect(window.visibleItems.length).toBeLessThan(25)
    expect(window.topSpacerPx + window.visibleItems.length * 60 + window.bottomSpacerPx).toBe(60_000)
    for (const row of window.visibleItems) {
      expect(row.key).toBe(`vitem-${row.index}`)
      expect(row.item).toBe(rows[row.index])
    }

    const measured = NativeScriptList.measureHeight(deep, window.startIndex, 120)
    expect(measured.virtualizer.sizes[String(window.startIndex)]).toBe(120)
    expect(NativeScriptList.computeWindow(measured, rows).totalHeight).toBeGreaterThan(60_000)
  })

  it("uses caller-provided stable keys when passed", () => {
    const keys = rows.map((_, i) => `id-${i}`)
    const window = NativeScriptList.computeWindow(NativeScriptList.scrolled(make(keys), 6_000), rows)
    for (const row of window.visibleItems) expect(row.key).toBe(`id-${row.index}`)
  })

  it("returns the same Model for a known height or count", () => {
    const model = NativeScriptList.measureHeight(make(), 3, 79.6)
    expect(model.virtualizer.sizes["3"]).toBe(80)
    expect(NativeScriptList.measureHeight(model, 3, 80.2)).toBe(model)
    expect(NativeScriptList.setCount(model, rows.length)).toBe(model)
  })

  it("follows a change in count and renders nothing for an empty list", () => {
    const shorter = NativeScriptList.setCount(make(), 5)
    const window = NativeScriptList.computeWindow(shorter, rows)
    expect(window.visibleItems.map((row) => row.index)).toEqual([0, 1, 2, 3, 4])
    expect(window.totalHeight).toBe(300)

    const empty = NativeScriptList.init({ totalCount: 0 })
    expect(NativeScriptList.computeWindow(empty, [])).toEqual({
      startIndex: 0,
      endIndex: -1,
      totalHeight: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      visibleItems: []
    })
  })
})
