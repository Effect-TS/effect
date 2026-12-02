import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Deferred, Effect, Schema } from "effect"

const passed = (runs: number) => ({ _tag: "Passed", runs, discards: 0 }) as const

describe("Arbitrary.CheckDefaults", () => {
  const arbitrary = Arbitrary.Constant(true)

  it.effect("scopes defaults, respects explicit overrides and undefined fallbacks, and falls back to built-ins", () =>
    Effect.gen(function*() {
      const check = Arbitrary.checkEffect(arbitrary, () => true)
      const [few, many] = yield* Effect.all([
        check.pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 2 })),
        check.pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 5 }))
      ], { concurrency: "unbounded" })
      assert.deepStrictEqual(few, passed(2))
      assert.deepStrictEqual(many, passed(5))
      assert.deepStrictEqual(yield* check, passed(100))

      const discarded = Arbitrary.filter(arbitrary, () => false)
      yield* Effect.gen(function*() {
        assert.deepStrictEqual(yield* Arbitrary.checkEffect(arbitrary, () => true, { runs: 2 }), passed(2))
        assert.deepStrictEqual(yield* Arbitrary.checkEffect(arbitrary, () => true, { runs: undefined }), passed(50))
        const updated = yield* Arbitrary.checkEffect(discarded, () => true).pipe(
          Effect.updateService(Arbitrary.CheckDefaults, (defaults) => ({ ...defaults, runs: 1 }))
        )
        assert.deepStrictEqual(updated, { _tag: "Exhausted", diagnostics: [], runs: 0, discards: 1, seed: "outer" })
      }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 50, maxDiscards: 0, seed: "outer" }))
    }))

  it.effect("uses default concurrency unless overridden", () =>
    Effect.gen(function*() {
      const ready = yield* Deferred.make<void>()
      let active = 0
      const result = yield* Arbitrary.checkEffect(Arbitrary.Constant(0), () =>
        Effect.gen(function*() {
          if (++active === 3) yield* Deferred.succeed(ready, undefined)
          yield* Deferred.await(ready)
          return true
        }))
      assert.deepStrictEqual(result, passed(3))

      let maximum = 0
      active = 0
      yield* Arbitrary.checkEffect(Arbitrary.Constant(0), () =>
        Effect.gen(function*() {
          maximum = Math.max(maximum, ++active)
          yield* Effect.yieldNow
          active--
          return true
        }), { concurrency: 1 })
      assert.strictEqual(maximum, 1)
    }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 3, concurrency: 3 })))

  it.effect("applies checking defaults without affecting replay", () =>
    Effect.gen(function*() {
      const arrays = Arbitrary.schema(Schema.Array(Schema.Boolean))
      const options = { runs: 1, size: 10, maxShrinks: 0, seed: "check" }
      const expected = yield* Arbitrary.checkEffect(arrays, () => false, options)
      assert.deepStrictEqual(
        yield* Arbitrary.checkEffect(arrays, () => false).pipe(Effect.provideService(Arbitrary.CheckDefaults, options)),
        expected
      )
      assert.strictEqual(expected._tag, "Falsified")
      if (expected._tag === "Falsified") {
        const replayed = yield* Arbitrary.checkEffect(arrays, () => false, { replay: expected.replay }).pipe(
          Effect.provideService(Arbitrary.CheckDefaults, {
            runs: -1,
            size: -1,
            maxDiscards: -1,
            maxShrinks: -1,
            concurrency: 0
          })
        )
        assert.deepStrictEqual(replayed, expected)
      }
    }))
})

describe("Arbitrary.SampleDefaults", () => {
  it.effect("applies defaults, respects overrides and undefined fallbacks, and stays independent of CheckDefaults", () =>
    Effect.gen(function*() {
      const constant = Arbitrary.Constant(true)
      const arrays = Arbitrary.schema(Schema.Array(Schema.Boolean))
      const options = { count: 5, size: 4, seed: "sample" }
      const expected = yield* Arbitrary.sampleEffect(arrays, options)

      yield* Effect.gen(function*() {
        assert.deepStrictEqual(yield* Arbitrary.sampleEffect(arrays, { seed: undefined }), expected)
        assert.deepStrictEqual(yield* Arbitrary.sampleEffect(arrays, { size: 0 }), [[], [], [], [], []])
        assert.deepStrictEqual(yield* Arbitrary.sampleEffect(constant, { count: 0 }), [])
      }).pipe(Effect.provideService(Arbitrary.SampleDefaults, options))

      const error = yield* Arbitrary.sampleEffect(Arbitrary.filter(constant, () => false)).pipe(
        Effect.provideService(Arbitrary.SampleDefaults, { count: 1, maxDiscards: 0, seed: 0 }),
        Effect.flip
      )
      assert.deepStrictEqual(error, { _tag: "SampleError", diagnostics: [], generated: 0, discards: 1, seed: 0 })

      const independent = yield* Arbitrary.sampleEffect(constant).pipe(
        Effect.provideService(Arbitrary.CheckDefaults, { runs: 4 })
      )
      assert.strictEqual(independent.length, 10)
    }))
})
