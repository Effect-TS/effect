import { assert } from "@effect/vitest"
import { Arbitrary, Config, Context, Effect, Layer, Schema } from "effect"
import { Test, TestAnnotation, TestFailure, TestProperty, TestReport } from "effect/testing"
import { failureOf, outcomes } from "./support.ts"

const boundedInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
const wideInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10000 }))

const propertyFailureOf = (report: TestReport.Report, labels: ReadonlyArray<string>): TestFailure.PropertyFailed => {
  const failure = TestFailure.failures(failureOf(TestReport.test(report, labels)?.result).cause)[0]
  assert.strictEqual(failure?._tag, "PropertyFailed")
  return failure as TestFailure.PropertyFailed
}

class Multiplier extends Context.Service<Multiplier, number>()("test/Multiplier") {
  static readonly layer = Layer.succeed(Multiplier, 2)
}

export default Test.root("Property")(function*() {
  // L1
  yield* Test.suite("passing properties")(function*() {
    const rows: ReadonlyArray<readonly [string, (label: string) => Test.Spec<never>]> = [
      [
        "tuple of Schemas returning boolean",
        (label) => Test.prop({ label, runs: 25 })([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)
      ],
      [
        "record of Schemas returning nothing",
        (label) =>
          Test.prop({ label, runs: 25 })({ a: Schema.Int, b: Schema.Int }, ({ a, b }) => {
            assert.strictEqual(a + b, b + a)
          })
      ],
      [
        "tuple of arbitraries returning an Effect of boolean",
        (label) =>
          Test.prop({ label, runs: 25 })(
            [Arbitrary.schema(Schema.Int), Arbitrary.Constant(0)],
            ([n, zero]) => Effect.succeed(n + zero === n)
          )
      ],
      [
        "record of Schema and arbitrary returning an Effect of void",
        (label) =>
          Test.prop({ label, runs: 25 })(
            { n: Schema.Int, even: Arbitrary.map(Arbitrary.schema(boundedInt), (x) => x * 2) },
            ({ even, n }) =>
              Effect.sync(() => {
                assert.strictEqual(even % 2, 0)
                assert.strictEqual(n + even - even, n)
              })
          )
      ],
      [
        "tuple of Schemas with generator function returning boolean",
        (label) =>
          Test.prop({ label, runs: 25 })([Schema.Int, Schema.Int], function*([a, b]) {
            const sum = yield* Effect.succeed(a + b)
            return sum === b + a
          })
      ],
      [
        "record of Schemas with generator function returning nothing",
        (label) =>
          Test.prop({ label, runs: 25 })({ a: Schema.Int, b: Schema.Int }, function*({ a, b }) {
            const sum = yield* Effect.succeed(a + b)
            assert.strictEqual(sum, b + a)
          })
      ]
    ]

    for (const [kind, makeProp] of rows) {
      yield* makeProp(`a passing property holds for ${kind}`)
    }
  })

  // L2
  yield* Test.suite("failing properties")(function*() {
    const rows: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
      ["returned false", Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], ([n]) => n < 5)],
      [
        "threw",
        Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], ([n]) => {
          if (n >= 5) throw new Error("too big")
        })
      ],
      [
        "returned a failing Effect",
        Test.prop({ label: "p", seed: 1, runs: 50 })(
          [boundedInt],
          ([n]) => n < 5 ? Effect.void : Effect.fail("too big")
        )
      ],
      [
        "generator failed",
        Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], function*([n]) {
          if (n >= 5) return yield* Effect.fail("too big")
        })
      ],
      [
        "generator threw",
        Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], function*([n]) {
          yield* Effect.void
          if (n >= 5) throw new Error("too big")
        })
      ]
    ]

    for (const [kind, spec] of rows) {
      yield* Test.test(`a property that ${kind} fails with PropertyFailed holding its shrunk input`)(function*() {
        const report = yield* Test.run(spec)
        assert.deepStrictEqual(outcomes(report), { p: "Failed" })
        const failure = propertyFailureOf(report, ["p"])
        assert.strictEqual(failure.result._tag, "Falsified")
        if (failure.result._tag === "Falsified") {
          assert.strictEqual(failure.result.shrunkInput.text, "[5]")
        }
      })
    }
  })

  // L3
  yield* Test.suite("PropertyFailed cause and replay")(function*() {
    yield* Test.test("a PropertyFailed of a property that threw has that error as cause and says how to replay it")(
      function*() {
        const boom = new Error("exploded")
        const report = yield* Test.run(
          Test.prop({ label: "throws", seed: 1, runs: 50 })([boundedInt], ([n]) => {
            if (n >= 5) throw boom
          })
        )
        const failure = propertyFailureOf(report, ["throws"])
        assert.strictEqual(failure.result._tag, "Falsified")
        if (failure.result._tag === "Falsified") {
          assert.isDefined(failure.result.cause)
          const inner = TestFailure.failures(failure.result.cause!)[0]
          assert.strictEqual(inner?._tag, "UnexpectedError")
          if (inner?._tag === "UnexpectedError") {
            assert.strictEqual(inner.message, "exploded")
          }
          assert.include(TestFailure.message(failure), `replay: ${failure.result.replay}`)
          const replayed = yield* Effect.flip(
            TestProperty.check([boundedInt], ([n]) => {
              if (n >= 5) throw boom
            }, { replay: failure.result.replay })
          )
          assert.strictEqual(replayed.result._tag, "Falsified")
          if (replayed.result._tag === "Falsified") {
            assert.strictEqual(TestFailure.toValue(replayed.result.shrunkInput).text, failure.result.shrunkInput.text)
          }
        }
      }
    )

    yield* Test.test("a PropertyFailed of a property that failed has that error as cause and says how to replay it")(
      function*() {
        const report = yield* Test.run(
          Test.prop({ label: "fails", seed: 1, runs: 50 })(
            [boundedInt],
            ([n]) => n < 5 ? Effect.void : Effect.fail("bad value")
          )
        )
        const failure = propertyFailureOf(report, ["fails"])
        assert.strictEqual(failure.result._tag, "Falsified")
        if (failure.result._tag === "Falsified") {
          assert.isDefined(failure.result.cause)
          const inner = TestFailure.failures(failure.result.cause!)[0]
          assert.strictEqual(inner?._tag, "UnexpectedError")
          if (inner?._tag === "UnexpectedError") {
            assert.strictEqual(inner.message, "bad value")
          }
          assert.include(TestFailure.message(failure), `replay: ${failure.result.replay}`)
        }
      }
    )

    yield* Test.test("a PropertyFailed of a property that returned false has no cause and says how to replay it")(
      function*() {
        const report = yield* Test.run(
          Test.prop({ label: "false", seed: 1, runs: 50 })([boundedInt], ([n]) => n < 5)
        )
        const failure = propertyFailureOf(report, ["false"])
        assert.strictEqual(failure.result._tag, "Falsified")
        if (failure.result._tag === "Falsified") {
          assert.isUndefined(failure.result.cause)
          assert.include(TestFailure.message(failure), `replay: ${failure.result.replay}`)
        }
      }
    )
  })

  // L4, L5, L6, L7, L8
  yield* Test.suite("seeds and settings")(function*() {
    // L4
    yield* Test.test("the seed of the test replays the values a property drew")(function*() {
      const first: Array<number> = []
      const firstReport = yield* Test.run(
        Test.prop({ label: "p", runs: 20 })([Schema.Int], ([n]) => {
          first.push(n)
        })
      )
      const p = TestReport.test(firstReport, ["p"])
      assert.isDefined(p)
      const recorded = TestAnnotation.get(p.annotations, TestAnnotation.seed)
      assert.isNumber(recorded)

      const second: Array<number> = []
      yield* Test.run(
        Test.prop({ label: "p", runs: 20, seed: recorded })([Schema.Int], ([n]) => {
          second.push(n)
        })
      )
      assert.deepStrictEqual(second, first)
      assert.strictEqual(second.length, 20)
    })

    // L5
    yield* Test.test({
      label: "TestProperty.check runs in any test using the test's settings by default",
      runs: 12
    })(function*() {
      let seen = 0
      yield* TestProperty.check([Schema.Int], () => {
        seen++
      })
      assert.strictEqual(seen, 12)
    })

    yield* Test.test({
      label: "TestProperty.check options win over the test's settings",
      runs: 50,
      shrinks: 50,
      size: 20
    })(function*() {
      let seen = 0
      yield* TestProperty.check([Schema.Int], () => {
        seen++
      }, { runs: 7 })
      assert.strictEqual(seen, 7)

      let maxLength = 0
      yield* TestProperty.check([Schema.Array(Schema.Int)], ([xs]) => {
        if (xs.length > maxLength) maxLength = xs.length
      }, { size: 0, runs: 20, seed: 1 })
      assert.strictEqual(maxLength, 0)

      const error = yield* Effect.flip(
        TestProperty.check([wideInt], ([n]) => n < 1, { maxShrinks: 0, seed: 1 })
      )
      assert.strictEqual(error.result._tag, "Falsified")
      if (error.result._tag === "Falsified") {
        assert.strictEqual(error.result.shrinks, 0)
        assert.deepStrictEqual(error.result.shrunkInput, error.result.initialInput)
      }
    })

    // L6
    yield* Test.suite("runs")(function*() {
      let count = 0
      yield* Test.beforeEach(Effect.sync(() => void (count = 0)))
      yield* Test.afterEach(Effect.sync(() => assert.strictEqual(count, 17)))

      yield* Test.prop({ label: "runs controls how many values a property tries", runs: 17 })([Schema.Int], () => {
        count++
      })
    })

    yield* Test.prop({ label: "size: 0 keeps generated arrays empty", runs: 25, size: 0, seed: 1 })(
      [Schema.Array(Schema.Int)],
      ([xs]) => xs.length === 0
    )

    yield* Test.test({ label: "a larger size allows larger generated values", runs: 25, size: 20, seed: 1 })(
      function*() {
        let maxLength = 0
        yield* TestProperty.check([Schema.Array(Schema.Int)], ([xs]) => {
          if (xs.length > maxLength) maxLength = xs.length
        })
        assert.isAbove(maxLength, 0)
      }
    )

    yield* Test.test("shrinks controls how far a failing value shrinks")(function*() {
      const noShrinkReport = yield* Test.run(
        Test.prop({ label: "p", seed: 1, runs: 50, shrinks: 0 })([wideInt], ([n]) => n < 1)
      )
      const fullShrinkReport = yield* Test.run(
        Test.prop({ label: "p", seed: 1, runs: 50, shrinks: 100 })([wideInt], ([n]) => n < 1)
      )
      const noShrink = propertyFailureOf(noShrinkReport, ["p"]).result
      const fullShrink = propertyFailureOf(fullShrinkReport, ["p"]).result
      assert.strictEqual(noShrink._tag, "Falsified")
      assert.strictEqual(fullShrink._tag, "Falsified")
      if (noShrink._tag === "Falsified" && fullShrink._tag === "Falsified") {
        assert.strictEqual(noShrink.shrinks, 0)
        assert.deepStrictEqual(noShrink.shrunkInput, noShrink.initialInput)
        assert.isAbove(fullShrink.shrinks, 0)
        assert.strictEqual(fullShrink.shrunkInput.text, "[1]")
      }
    })

    // L7
    yield* Test.prop({
      label: "Test.prop accepts env and layer options",
      env: { OFFSET: "10" },
      layer: Multiplier.layer,
      runs: 10
    })([boundedInt], function*([n]) {
      const offset = yield* Config.Number("OFFSET")
      const mult = yield* Multiplier
      assert.strictEqual(n * mult + offset, n * 2 + 10)
    })

    yield* Test.prop({ label: "Test.prop accepts failing: true", failing: true, runs: 5 })([boundedInt], () => false)

    yield* Test.test("Test.prop accepts tags and ignore options")(function*() {
      let ranIgnored = false
      const report = yield* Test.run(
        Test.suite("s")([
          Test.prop({ label: "tagged", tags: ["prop"], runs: 5 })([boundedInt], () => true),
          Test.prop({ label: "ignored", ignore: true, runs: 5 })([boundedInt], () => {
            ranIgnored = true
            return false
          })
        ])
      )
      assert.deepStrictEqual(outcomes(report), { "s › tagged": "Succeeded", "s › ignored": "Ignored" })
      assert.isFalse(ranIgnored)
      const tagged = TestReport.test(report, ["s", "tagged"])
      assert.isDefined(tagged)
      assert.deepStrictEqual(TestAnnotation.get(tagged.annotations, TestAnnotation.tagged), ["prop"])
    })

    // L8
    yield* Test.test("a property that fails for every value reports the first failure shrank after one run")(
      function*() {
        const report = yield* Test.run(
          Test.prop({ label: "always-fails", seed: 1, runs: 50 })([boundedInt], () => false)
        )
        const failure = propertyFailureOf(report, ["always-fails"])
        assert.strictEqual(failure.result._tag, "Falsified")
        if (failure.result._tag === "Falsified") {
          assert.strictEqual(failure.result.runs, 1)
          assert.strictEqual(failure.result.shrunkInput.text, "[0]")
        }
      }
    )
  })
})
