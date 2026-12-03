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
  })

  it("keeps the precision of a value near either end of the domain", () => {
    for (const domain of [[-1e16, 0], [0, -1e16]] as const) {
      const identity = Scale.linear(domain, domain)
      assert.strictEqual(identity(-1), -1)
      assert.strictEqual(Scale.invert(identity, -1), -1)
      assert.strictEqual(Scale.linear(domain, [domain[0] * 2, domain[1] * 2])(-1), -2)
    }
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
  })

  it("nice contains its input and starts and ends on a tick", () => {
    fc.assert(fc.property(domain, count, ([min, max], count) => {
      const [low, high] = Scale.nice([min, max], count)
      assert.isTrue(low <= min && high >= max)
      // With one tick, a domain around a round value, such as zero, can't
      // start and end on a tick, so it's widened once.
      if (count === 1) return
      const ticks = Scale.ticks([low, high], count)
      assert.strictEqual(ticks[0], low)
      assert.strictEqual(ticks[ticks.length - 1], high)
    }))
    // With one tick, the ends are widened once rather than until they settle.
    assert.deepStrictEqual(Scale.nice([-1, 1], 1), [-2, 2])
    assert.deepStrictEqual(Scale.nice([999, 1001], 1), [998, 1002])
    assert.deepStrictEqual(Scale.nice([0.87, 0.13], 10), [0.9, 0.1])
  })

  it("handles a domain of zero width, a non-finite one, and one with fewer representable values than ticks", () => {
    assert.deepStrictEqual(Scale.ticks([5, 5]), [5])
    assert.deepStrictEqual(Scale.nice([5, 5]), [5, 5])
    assert.strictEqual(Scale.linear([5, 5], [0, 100])(5), 50)
    assert.isNaN(Scale.linear([5, 5], [0, 100])(NaN))
    assert.deepStrictEqual(Scale.ticks([0, NaN]), [])
    assert.deepStrictEqual(Scale.ticks([0, Infinity]), [])
    // Only two numbers are representable here, so each is one tick.
    assert.deepStrictEqual(Scale.ticks([1e16, 1e16 + 2]), [1e16, 1e16 + 2])
  })

  it("handles a domain only a few doubles wide, or of subnormal numbers", () => {
    const ticks = Scale.ticks([1e-308, 5e-308], 4)
    assert.deepStrictEqual([ticks.length, ticks[0], ticks[4]], [5, 1e-308, 5e-308])
    assert.deepStrictEqual(Scale.ticks([1e-312, 5e-312], 4), [1e-312, 2e-312, 3e-312, 4e-312, 5e-312])
    assert.deepStrictEqual(Scale.nice([1e-312, 5e-312]), [1e-312, 5e-312])
    assert.deepStrictEqual(Scale.ticks([-5e-324, 5e-324]), [-5e-324, 0, 5e-324])
    const scale = Scale.linear([1e-308, 5e-308], [0, 400])
    assert.deepStrictEqual([scale(1e-308), scale(5e-308)], [0, 400])
    // A tick spacing finer than the doubles here would put ticks outside the domain.
    const [min, max] = [1.9999999999999982, 1.9999999999999987]
    assert.isTrue(Scale.ticks([min, max], 18).every((tick) => tick >= min && tick <= max))
    const [low, high] = Scale.nice([min, max], 18)
    assert.isTrue(low <= min && high >= max)
  })

  it("handles a domain or range wider than the largest number", () => {
    const wide = Scale.linear([0, 1], [-1e308, 1e308])
    assert.deepStrictEqual([0, 0.5, 1].map(wide), [-1e308, 0, 1e308])
    assert.deepStrictEqual([-1e308, 0, 1e308].map((position) => Scale.invert(wide, position)), [0, 0.5, 1])
    assert.deepStrictEqual(Scale.ticks([-1e308, 1e308], 4), [-1e308, -5e307, 0, 5e307, 1e308])
    assert.deepStrictEqual(Scale.ticks([0, Number.MAX_VALUE], 1), [0, 1e308])
    // A finite value far outside the domain still maps, though the fraction overflows.
    assert.strictEqual(Scale.linear([1e308, 1e308], [0, 100])(-1e308), 50)
    assert.strictEqual(Scale.linear([0, 1e-310], [0, 1e-310])(1), 1)
    assert.closeTo(Scale.linear([1e308, 1.1e308], [0, 1])(-1e308), -20, 1e-12)
    // No finite round value lies past the largest number, so that end stays.
    assert.deepStrictEqual(Scale.nice([1e308, Number.MAX_VALUE], 4), [1e308, Number.MAX_VALUE])
  })

  it("extent skips values that aren't finite", () => {
    assert.deepStrictEqual(Scale.extent([3, NaN, -1, Infinity, 7]), [-1, 7])
    assert.deepStrictEqual(Scale.extent([{ v: 2 }, { v: 9 }], (d) => d.v), [2, 9])
    assert.deepStrictEqual(Scale.extent([]), [0, 0])
  })

  it("band splits the range with separate inner and outer gaps", () => {
    const flush = Scale.band(4, [0, 70], { inner: 0.5, outer: 0 })
    assert.deepStrictEqual([0, 1, 2, 3].map(flush), [0, 20, 40, 60])
    assert.deepStrictEqual([flush.step, flush.width], [20, 10])
    const inset = Scale.band(2, [0, 100], { inner: 0.5, outer: 0.25 })
    assert.deepStrictEqual([inset(0), inset(1), inset.width], [12.5, 62.5, 25])
    const reversed = Scale.band(2, [100, 0], { inner: 0, outer: 0 })
    assert.deepStrictEqual([reversed(0), reversed(1), reversed.width], [50, 0, 50])
    // One band with no outer gap fills the range, as there's no neighbour to leave a gap for.
    const single = Scale.band(1, [0, 100], { inner: 0.5, outer: 0 })
    assert.deepStrictEqual([single(0), single.width], [0, 100])
    const solid = Scale.band(1, [0, 100], { inner: 1, outer: 0 })
    assert.deepStrictEqual([solid(0), solid.width], [0, 100])
  })

  it("nearest finds the closest sorted value", () => {
    assert.strictEqual(Scale.nearest([0, 10, 20], 14), 1)
    assert.strictEqual(Scale.nearest([0, 10, 20], 16), 2)
    assert.strictEqual(Scale.nearest([0, 10, 20], -5), 0)
    assert.strictEqual(Scale.nearest([{ x: 0 }, { x: 10 }], 7, (d) => d.x), 1)
    assert.strictEqual(Scale.nearest([], 3), -1)
  })
})
