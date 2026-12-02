import { afterAll, assert, describe, inject, it, layer } from "@effect/vitest"
import { Arbitrary, Effect, Layer, Schema } from "effect"

// The project running this file sets `provide: { "effect/Arbitrary/CheckDefaults": { runs: 7 } }`.
describe("check defaults from Vitest's provide option", () => {
  let plainRuns = 0
  let effectRuns = 0
  let overrideRuns = 0
  let layerRuns = 0

  afterAll(() => {
    assert.strictEqual(plainRuns, 7)
    assert.strictEqual(effectRuns, 7)
    assert.strictEqual(overrideRuns, 2)
    assert.strictEqual(layerRuns, 7)
  })

  it("passes the provided value to the workers", () => {
    assert.deepStrictEqual(inject("effect/Arbitrary/CheckDefaults"), { runs: 7 })
  })

  it.prop("applies to plain property tests", [Schema.Boolean], () => {
    plainRuns++
  })

  it.effect.prop("applies to Effect property tests", [Schema.Boolean], () =>
    Effect.sync(() => {
      effectRuns++
    }))

  it.prop("lets a property test override them", [Schema.Boolean], () => {
    overrideRuns++
  }, { arbitrary: { runs: 2 } })

  layer(Layer.empty)("layer blocks", (it) => {
    it.effect.prop("applies to property tests in a layer", [Schema.Boolean], () =>
      Effect.sync(() => {
        layerRuns++
      }))
  })

  it.effect("applies to checks run by an Effect test", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* Arbitrary.CheckDefaults, { runs: 7 })
      const result = yield* Arbitrary.checkEffect(Arbitrary.Constant(true), () => true)
      assert.deepStrictEqual(result, { _tag: "Passed", runs: 7, discards: 0 })
    }))

  it.effect("lets the test provide its own defaults", () =>
    Effect.gen(function*() {
      const result = yield* Arbitrary.checkEffect(Arbitrary.Constant(true), () => true)
      assert.deepStrictEqual(result, { _tag: "Passed", runs: 3, discards: 0 })
    }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 3 })))
})
