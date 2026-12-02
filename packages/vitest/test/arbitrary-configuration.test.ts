import { afterAll, assert, beforeAll, beforeEach, describe, inject, it, layer, vi } from "@effect/vitest"
import { Arbitrary, Effect, Layer, Schema } from "effect"

// The `@effect/vitest-provide` project sets `provide: { "effect/Arbitrary/CheckDefaults": { runs: 7 } }`.
describe("check defaults from Vitest's provide option", { concurrent: false }, () => {
  let plainRuns = 0
  let effectRuns = 0
  let overrideRuns = 0
  let layerRuns = 0
  let beforeAllRuns = 0
  let beforeEachRuns = 0

  beforeAll(() =>
    Effect.map(Arbitrary.checkEffect(Arbitrary.Constant(true), () => true), (result) => {
      if (result._tag === "Passed") beforeAllRuns = result.runs
    })
  )

  describe("valid provided defaults", () => {
    beforeEach(() =>
      Effect.map(Arbitrary.checkEffect(Arbitrary.Constant(true), () => true), (result) => {
        if (result._tag === "Passed") beforeEachRuns = result.runs
      })
    )

    afterAll(() => {
      assert.strictEqual(plainRuns, 7)
      assert.strictEqual(effectRuns, 7)
      assert.strictEqual(overrideRuns, 2)
      assert.strictEqual(layerRuns, 7)
      assert.strictEqual(beforeAllRuns, 7)
      assert.strictEqual(beforeEachRuns, 7)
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

    it.effect("applies to checks in Effect tests and lets the test override them", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* Arbitrary.CheckDefaults, { runs: 7 })
        const inherited = yield* Arbitrary.checkEffect(Arbitrary.Constant(true), () => true)
        assert.deepStrictEqual(inherited, { _tag: "Passed", runs: 7, discards: 0 })
        const overridden = yield* Arbitrary.checkEffect(Arbitrary.Constant(true), () => true).pipe(
          Effect.provideService(Arbitrary.CheckDefaults, { runs: 3 })
        )
        assert.deepStrictEqual(overridden, { _tag: "Passed", runs: 3, discards: 0 })
      }))
  })

  describe("validation", () => {
    const provided = inject("effect/Arbitrary/CheckDefaults") as Record<string, unknown>

    describe("explicit undefined fields", () => {
      beforeAll(() => {
        provided.size = undefined
      })
      afterAll(() => {
        delete provided.size
      })

      it.effect("accepts explicit undefined fields", () =>
        Effect.gen(function*() {
          const result = yield* Arbitrary.checkEffect(Arbitrary.Constant(true), () => true)
          assert.deepStrictEqual(result, { _tag: "Passed", runs: 7, discards: 0 })
        }))
    })

    describe("invalid provided options", () => {
      const logged: Array<string> = []
      const collect = (...args: Array<unknown>) => {
        logged.push(args.map(String).join(" "))
      }

      beforeAll(() => {
        vi.spyOn(console, "log").mockImplementation(collect)
        vi.spyOn(console, "error").mockImplementation(collect)
      })
      afterAll(() => vi.restoreAllMocks())

      describe("unknown keys", () => {
        beforeAll(() => {
          logged.length = 0
          provided.run = 7
        })
        afterAll(() => {
          delete provided.run
          assert.isTrue(
            logged.some((line) =>
              line.includes("Invalid \"effect/Arbitrary/CheckDefaults\"") && line.includes("[\"run\"]")
            )
          )
        })

        it.effect.fails("rejects unknown keys", () => Effect.void)
      })

      describe("invalid values", () => {
        beforeAll(() => {
          logged.length = 0
          provided.runs = 0
        })
        afterAll(() => {
          provided.runs = 7
          assert.isTrue(
            logged.some((line) =>
              line.includes("Invalid \"effect/Arbitrary/CheckDefaults\"") && line.includes("[\"runs\"]")
            )
          )
        })

        it.effect.fails("rejects non-positive runs", () => Effect.void)
      })
    })
  })
})
