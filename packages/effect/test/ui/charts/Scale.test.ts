import { assert, describe, it } from "@effect/vitest"
import { Scale } from "effect/ui/charts"
import * as fc from "fast-check"

const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true })
const domain = fc.tuple(finite, fc.double({ min: 1e-3, max: 1e6, noNaN: true }))
  .map(([start, width]): Scale.Interval => [start, start + width])
const count = fc.integer({ min: 1, max: 20 })

describe("Scale", () => {
  it("invert undoes linear", () => {
    fc.assert(fc.property(domain, domain, finite, (domain, range, value) => {
      const scale = Scale.linear(domain, range)
      const back = Scale.invert(scale, scale(value))
      assert.isTrue(Math.abs(back - value) <= 1e-6 * Math.max(1, Math.abs(value), domain[1] - domain[0]))
    }))
    // Precision near either end of a wide domain.
    for (const domain of [[-1e16, 0], [0, -1e16]] as const) {
      const identity = Scale.linear(domain, domain)
      assert.strictEqual(identity(-1), -1)
      assert.strictEqual(Scale.invert(identity, -1), -1)
      assert.strictEqual(Scale.linear(domain, [domain[0] * 2, domain[1] * 2])(-1), -2)
    }
    const flat = Scale.linear([5, 5], [0, 100])
    assert.strictEqual(flat(5), 50)
    assert.isNaN(flat(NaN))
    assert.closeTo(Scale.linear([1e-308, 5e-308], [0, 400])(3e-308), 200, 1e-12)
    const wide = Scale.linear([0, 1], [-1e308, 1e308])
    assert.strictEqual(wide(0.5), 0)
    assert.strictEqual(Scale.invert(wide, 0), 0.5)
    assert.closeTo(Scale.linear([1e308, 1.1e308], [0, 1])(-1e308), -20, 1e-12)
  })

  it("ticks are round, evenly spaced and inside the domain", () => {
    fc.assert(fc.property(domain, count, ([min, max], count) => {
      const ticks = Scale.ticks([max, min], count)
      assert.isTrue(ticks.every((tick) => tick >= min && tick <= max))
      if (ticks.length < 2) return
      const power = 10 ** Math.floor(Math.log10(ticks[1]! - ticks[0]!))
      const mantissa = (ticks[1]! - ticks[0]!) / power
      assert.isTrue([1, 2, 5, 10].some((round) => Math.abs(mantissa - round) < 1e-4))
      const step = Math.round(mantissa) * power
      ticks.forEach((tick, i) => {
        const index = tick / step
        assert.isTrue(Math.abs(index - Math.round(index)) <= 1e-9 * Math.max(1, Math.abs(index)))
        assert.isTrue(Math.abs(index - ticks[0]! / step - i) <= 1e-9 * Math.max(1, Math.abs(index)))
      })
    }))
    assert.deepStrictEqual(Scale.ticks([5, 5]), [5])
    assert.deepStrictEqual(Scale.ticks([0, NaN]), [])
    assert.deepStrictEqual(Scale.ticks([0, Infinity]), [])
    assert.deepStrictEqual(Scale.ticks([1e16, 1e16 + 2]), [1e16, 1e16 + 2])
    const tiny = Scale.ticks([1e-308, 5e-308], 4)
    assert.deepStrictEqual([tiny.length, tiny[0], tiny[4]], [5, 1e-308, 5e-308])
    assert.deepStrictEqual(Scale.ticks([1e-312, 5e-312], 4), [1e-312, 2e-312, 3e-312, 4e-312, 5e-312])
    assert.deepStrictEqual(Scale.ticks([-5e-324, 5e-324]), [-5e-324, 0, 5e-324])
    const [min, max] = [1.9999999999999982, 1.9999999999999987]
    assert.isTrue(Scale.ticks([min, max], 18).every((tick) => tick >= min && tick <= max))
    assert.deepStrictEqual(Scale.ticks([-1e308, 1e308], 4), [-1e308, -5e307, 0, 5e307, 1e308])
    assert.deepStrictEqual(Scale.ticks([0, Number.MAX_VALUE], 1), [0, 1e308])
  })

  it("nice contains its input and starts and ends on a tick", () => {
    fc.assert(fc.property(domain, count, ([min, max], count) => {
      const [low, high] = Scale.nice([min, max], count)
      assert.isTrue(low <= min && high >= max)
      // A count of one widens once; the new domain may use different tick spacing.
      if (count === 1) return
      const ticks = Scale.ticks([low, high], count)
      assert.strictEqual(ticks[0], low)
      assert.strictEqual(ticks[ticks.length - 1], high)
    }))
    assert.deepStrictEqual(Scale.nice([-1, 1], 1), [-2, 2])
    assert.deepStrictEqual(Scale.nice([999, 1001], 1), [998, 1002])
    assert.deepStrictEqual(Scale.nice([0.87, 0.13], 10), [0.9, 0.1])
    assert.deepStrictEqual(Scale.nice([5, 5]), [5, 5])
    assert.deepStrictEqual(Scale.nice([1e308, Number.MAX_VALUE], 4), [1e308, Number.MAX_VALUE])
  })

  it("extent skips values that aren't finite", () => {
    assert.deepStrictEqual(Scale.extent([3, NaN, -1, Infinity, 7]), [-1, 7])
    assert.deepStrictEqual(Scale.extent([{ v: 2 }, { v: 9 }], (d) => d.v), [2, 9])
    assert.deepStrictEqual(Scale.extent([]), [0, 0])
  })

  it("band splits the range with separate inner and outer gaps", () => {
    const inset = Scale.band(2, [0, 100], { inner: 0.5, outer: 0.25 })
    assert.deepStrictEqual([inset(0), inset(1), inset.step, inset.width], [12.5, 62.5, 50, 25])
    const reversed = Scale.band(2, [100, 0], { inner: 0, outer: 0 })
    assert.deepStrictEqual([reversed(0), reversed(1), reversed.step, reversed.width], [50, 0, -50, 50])
    const solid = Scale.band(1, [0, 100], { inner: 1, outer: 0 })
    assert.deepStrictEqual([solid(0), solid.width], [0, 100])
  })

  it("nearest finds the closest sorted value", () => {
    assert.strictEqual(Scale.nearest([0, 10, 20], 14), 1)
    assert.strictEqual(Scale.nearest([0, 10, 20], 16), 2)
    assert.strictEqual(Scale.nearest([{ x: 0 }, { x: 10 }], 7, (d) => d.x), 1)
    assert.strictEqual(Scale.nearest([], 3), -1)
  })
})
