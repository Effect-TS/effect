import { assert, describe, it } from "@effect/vitest"
import { Virtualizer } from "effect/ui"

describe("Virtualizer", () => {
  it("plans a large measured list without visiting every unmeasured row", () => {
    const props = { count: 50_000, itemSize: 32, overscan: 12 }
    let lookups = 0
    const sizes = new Proxy({ "1": 16, "40000": 48, "60000": 32 }, {
      get: (target, key, receiver) => {
        lookups++
        return Reflect.get(target, key, receiver)
      }
    })
    const model: Virtualizer.Model = {
      ...Virtualizer.init(props),
      sizes,
      gap: 4,
      height: 800,
      position: { index: 40_000, key: null, offset: 0 }
    }
    const plan = Virtualizer.plan(model, props)

    assert.strictEqual(plan.offsetOf(1), 36)
    assert.strictEqual(plan.offsetOf(2), 56)
    assert.strictEqual(plan.offsetOf(40_000), 1_439_984)
    assert.strictEqual(plan.offsetOf(40_001), 1_440_036)
    assert.strictEqual(plan.total, 1_799_996)
    assert.include(plan.items, 40_000)
    // A sparse layout only reads stored sizes, not every possible row.
    assert.isBelow(lookups, 50)
  })

  it("uses the new estimate and offsets as the measured sizes change", () => {
    const props = { count: 100_000, itemSize: 16 }
    const model = {
      ...Virtualizer.init(props),
      sizes: { "0": 16, "2": 32 }
    }
    const before = Virtualizer.plan(model, props)
    const after = Virtualizer.plan({
      ...model,
      sizes: { ...model.sizes, "1": 48 }
    }, props)

    assert.strictEqual(before.offsetOf(3), 72)
    assert.strictEqual(before.total, 2_400_000)
    assert.strictEqual(after.offsetOf(2), 64)
    assert.strictEqual(after.total, 3_200_000)
    assert.strictEqual(before.offsetOf(2), 40)
  })

  it("preserves explicit sizes, keyed rows and fractional estimates", () => {
    const props = { count: 4, itemSize: 10 }
    const model = {
      ...Virtualizer.init(props),
      sizes: { "0": 10, a: 30 }
    }
    const keyed = Virtualizer.plan(model, { ...props, keys: ["a", "b", "c", "d"] })
    const explicit = Virtualizer.plan(model, { ...props, sizes: [50, 5, 7, 9] })
    const fractional = Virtualizer.plan({
      ...model,
      sizes: { "0": 12, "1": 13 }
    }, props)

    assert.strictEqual(keyed.offsetOf(1), 30)
    assert.strictEqual(keyed.total, 90)
    assert.strictEqual(explicit.total, 31)
    assert.strictEqual(fractional.offsetOf(3), 37.5)
    assert.strictEqual(fractional.total, 50)
  })
})
