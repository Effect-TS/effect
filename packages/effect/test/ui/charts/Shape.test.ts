import { assert, describe, it } from "@effect/vitest"
import { Number } from "effect"
import { Shape } from "effect/ui/charts"
import * as fc from "fast-check"

const TAU = 2 * Math.PI
const value = fc.double({ min: -1e6, max: 1e6, noNaN: true })

describe("Shape", () => {
  it("pie angles sum to a full turn, with an empty slice for a value that isn't positive", () => {
    fc.assert(fc.property(fc.array(value, { minLength: 1 }), (values) => {
      const slices = Shape.pie([...values, 1])
      slices.forEach((slice, i) => {
        assert.strictEqual(slice.start, i === 0 ? 0 : slices[i - 1]!.end)
        assert.isTrue(slice.end >= slice.start)
        if (!((values[i] ?? 1) > 0)) assert.strictEqual(slice.end, slice.start)
      })
      assert.strictEqual(slices[slices.length - 1]!.end, TAU)
    }))
    assert.deepStrictEqual(Shape.pie([0, -1]), [{ start: 0, end: 0 }, { start: 0, end: 0 }])
    assert.deepStrictEqual(Shape.pie([1, Infinity, 1]), [
      { start: 0, end: Math.PI },
      { start: Math.PI, end: Math.PI },
      { start: Math.PI, end: TAU }
    ])
    // A total that overflows is rescaled.
    assert.deepStrictEqual(Shape.pie([1e308, 1e308]), [{ start: 0, end: Math.PI }, { start: Math.PI, end: TAU }])
  })

  it("stack totals match, with negative values stacked below zero", () => {
    fc.assert(fc.property(fc.array(fc.array(value, { minLength: 3, maxLength: 3 }), { minLength: 1 }), (series) => {
      const spans = Shape.stack(series)
      for (let i = 0; i < 3; i++) {
        const column = series.map((values) => values[i]!)
        const high = Math.max(...spans.map((spans) => spans[i]![1]))
        const low = Math.min(...spans.map((spans) => spans[i]![0]))
        assert.closeTo(high, Math.max(0, Number.sumAll(column.filter((value) => value > 0))), 1e-3)
        assert.closeTo(low, Math.min(0, Number.sumAll(column.filter((value) => value < 0))), 1e-3)
        spans.forEach((spans, s) => assert.closeTo(spans[i]![1] - spans[i]![0], Math.abs(column[s]!), 1e-3))
      }
    }))
  })

  it("monotone stays between each pair of points", () => {
    const points = fc.array(fc.tuple(fc.integer({ min: 1, max: 50 }), fc.integer({ min: -500, max: 500 })), {
      minLength: 3
    }).map((steps) => {
      let x = 0
      return steps.map(([dx, y]) => ({ x: x += dx, y }))
    })
    fc.assert(fc.property(points, (points) => {
      const segments = Shape.monotone(points).slice(1).split("C").slice(1)
      assert.strictEqual(segments.length, points.length - 1)
      segments.forEach((segment, i) => {
        const low = Math.min(points[i]!.y, points[i + 1]!.y) - 0.01
        const high = Math.max(points[i]!.y, points[i + 1]!.y) + 0.01
        for (const pair of segment.split(" ")) {
          const y = parseFloat(pair.split(",")[1]!)
          assert.isTrue(y >= low && y <= high)
        }
      })
    }))
  })

  it("leaves a gap for a point without a value, and closes each part of an area on its own", () => {
    const points = [{ x: 0, y: 10 }, { x: 1.236, y: 20 }, { x: 2, y: NaN }, { x: 3, y: 5 }, { x: 4, y: 0 }]
    assert.strictEqual(Shape.line(points), "M0,10L1.24,20M3,5L4,0")
    assert.strictEqual(Shape.area(points, 30), "M0,10L1.24,20L1.24,30L0,30ZM3,5L4,0L4,30L3,30Z")
    const below = points.map((point) => ({ x: point.x, y: 40 }))
    assert.strictEqual(Shape.area(points, below), "M0,10L1.24,20L1.24,40L0,40ZM3,5L4,0L4,40L3,40Z")
    assert.strictEqual(Shape.area(points, below.slice(0, 2)), "M0,10L1.24,20L1.24,40L0,40Z")
    assert.strictEqual(Shape.area(points, NaN), "")
  })

  it("draws a slice, and a full turn without a seam", () => {
    assert.strictEqual(
      Shape.arc({ x: 50, y: 50, outer: 40, start: 0, end: Math.PI / 2 }),
      "M50,10A40,40 0 0 1 90,50L50,50Z"
    )
    assert.strictEqual(
      Shape.arc({ x: 50, y: 50, outer: 40, inner: 20, start: 0, end: TAU }),
      "M50,10A40,40 0 0 1 50,90A40,40 0 0 1 50,10ZM50,30A20,20 0 0 0 50,70A20,20 0 0 0 50,30Z"
    )
    assert.strictEqual(Shape.arc({ x: 50, y: 50, outer: 40, start: 1, end: 1 }), "")
  })
})
