import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Deferred, Effect, Schema } from "effect"

const passed = (runs: number) => ({ _tag: "Passed", runs, discards: 0 }) as const

describe("Arbitrary.CheckDefaults", () => {
  const arbitrary = Arbitrary.Constant(true)

  it.effect("supplies options the call leaves out", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(arbitrary, () => true), passed(1000))
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(arbitrary, () => true, { runs: 2 }), passed(2))
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(arbitrary, () => true, { runs: undefined }), passed(1000))
    }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 1000 })))

  it.effect("falls back to the built-in defaults", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* Arbitrary.CheckDefaults, {})
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(arbitrary, () => true), passed(100))
    }))

  it.effect("applies discard and seed defaults", () =>
    Effect.gen(function*() {
      const discarded = Arbitrary.filter(arbitrary, () => false)
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(discarded, () => true, { runs: 1 }), {
        _tag: "Exhausted",
        diagnostics: [],
        runs: 0,
        discards: 1,
        seed: "defaults"
      })
    }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { maxDiscards: 0, seed: "defaults" })))

  it.effect("uses the default concurrency unless the call overrides it", () =>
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

  it.effect("is scoped to the Effect it is provided to", () =>
    Effect.gen(function*() {
      const check = Arbitrary.checkEffect(arbitrary, () => true)
      const [few, many] = yield* Effect.all([
        check.pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 2 })),
        check.pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 5 }))
      ], { concurrency: "unbounded" })
      assert.deepStrictEqual(few, passed(2))
      assert.deepStrictEqual(many, passed(5))
      assert.deepStrictEqual(yield* check, passed(100))
    }))

  it.effect("merges an override onto the enclosing defaults with updateService", () =>
    Effect.gen(function*() {
      const discarded = Arbitrary.filter(arbitrary, () => false)
      const result = yield* Arbitrary.checkEffect(discarded, () => true).pipe(
        Effect.updateService(Arbitrary.CheckDefaults, (defaults) => ({ ...defaults, runs: 1 }))
      )
      assert.deepStrictEqual(result, { _tag: "Exhausted", diagnostics: [], runs: 0, discards: 1, seed: "outer" })
    }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 50, maxDiscards: 0, seed: "outer" })))

  it.effect("applies checking defaults without changing replay", () =>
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
  it.effect("supplies options the call leaves out", () =>
    Effect.gen(function*() {
      const arbitrary = Arbitrary.Constant(true)
      assert.deepStrictEqual(yield* Arbitrary.sampleEffect(arbitrary), [true, true, true])
      assert.deepStrictEqual(yield* Arbitrary.sampleEffect(arbitrary, { count: 0 }), [])
    }).pipe(Effect.provideService(Arbitrary.SampleDefaults, { count: 3 })))

  it.effect("is independent of the check defaults", () =>
    Effect.gen(function*() {
      const arbitrary = Arbitrary.Constant(true)
      assert.strictEqual((yield* Arbitrary.sampleEffect(arbitrary)).length, 10)
    }).pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 4 })))

  it.effect("applies size and seed defaults and keeps undefined fallbacks", () =>
    Effect.gen(function*() {
      const arbitrary = Arbitrary.schema(Schema.Array(Schema.Boolean))
      const options = { count: 5, size: 4, seed: "sample" }
      const expected = yield* Arbitrary.sampleEffect(arbitrary, options)
      const withDefaults = Effect.provideService(Arbitrary.SampleDefaults, options)
      assert.deepStrictEqual(yield* withDefaults(Arbitrary.sampleEffect(arbitrary, { seed: undefined })), expected)
      assert.deepStrictEqual(yield* withDefaults(Arbitrary.sampleEffect(arbitrary, { size: 0 })), [[], [], [], [], []])
      const error = yield* Arbitrary.sampleEffect(Arbitrary.filter(Arbitrary.Constant(true), () => false)).pipe(
        Effect.provideService(Arbitrary.SampleDefaults, { count: 1, maxDiscards: 0, seed: 0 }),
        Effect.flip
      )
      assert.deepStrictEqual(error, { _tag: "SampleError", diagnostics: [], generated: 0, discards: 1, seed: 0 })
    }))
})
