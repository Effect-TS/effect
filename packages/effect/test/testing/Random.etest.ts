import { assert } from "@effect/vitest"
import { Cause, Effect, Exit, Random } from "effect"
import { Test, TestAnnotation, TestRandom, TestServices } from "effect/testing"
import { outcomes, runSpec, testOf } from "./support.ts"

const drawSample = Effect.all([
  Random.nextInt,
  Random.next,
  Random.nextBoolean,
  Random.nextIntBetween(0, 1000)
])

export default Test.root("Random")(function*() {
  yield* Test.suite("seeds")(function*() {
    // K1
    yield* Test.test("each test draws from a seed of its own, recorded on it")(function*() {
      const seenSeeds: Record<string, number> = {}
      const run = yield* runSpec(
        Test.suite("s")([
          Test.test("a")(function*() {
            seenSeeds.a = yield* TestRandom.seed
            yield* Random.nextInt
          }),
          Test.test("b")(function*() {
            seenSeeds.b = yield* TestRandom.seed
            yield* Random.next
          })
        ])
      )
      const seedA = TestAnnotation.get(testOf(run, "a").annotations, TestAnnotation.seed)
      const seedB = TestAnnotation.get(testOf(run, "b").annotations, TestAnnotation.seed)
      assert.strictEqual(seedA, seenSeeds.a)
      assert.strictEqual(seedB, seenSeeds.b)
      assert.isNumber(seedA)
      assert.isNumber(seedB)
      assert.notStrictEqual(seedA, seedB)
    })

    // K2
    yield* Test.test("the seed option replays the values a test drew")(function*() {
      let first: ReadonlyArray<unknown> = []
      const run1 = yield* runSpec(
        Test.test("draws")(function*() {
          first = yield* drawSample
        })
      )
      const recorded = TestAnnotation.get(testOf(run1, "draws").annotations, TestAnnotation.seed)
      assert.isNumber(recorded)

      let second: ReadonlyArray<unknown> = []
      const run2 = yield* runSpec(
        Test.test({ label: "draws", seed: recorded })(function*() {
          second = yield* drawSample
        })
      )
      assert.deepStrictEqual(second, first)
      assert.strictEqual(TestAnnotation.get(testOf(run2, "draws").annotations, TestAnnotation.seed), recorded)
    })

    // K3
    yield* Test.test("a test that draws nothing records no seed")(function*() {
      const run = yield* runSpec(
        Test.suite("s")([
          Test.test("silent")(Effect.void),
          Test.test({ label: "seeded-silent", seed: 42 })(function*() {
            assert.strictEqual(yield* TestRandom.seed, 42)
          })
        ])
      )
      assert.isUndefined(TestAnnotation.get(testOf(run, "silent").annotations, TestAnnotation.seed))
      assert.isUndefined(TestAnnotation.get(testOf(run, "seeded-silent").annotations, TestAnnotation.seed))
    })

    // K4
    yield* Test.test("the seed nearest to a test wins")(function*() {
      const run = yield* runSpec(
        Test.suite("root")([
          Test.test("from-run")(Random.nextInt),
          Test.suite({ label: "outer", seed: 100 })([
            Test.test("from-outer")(Random.nextInt),
            Test.suite({ label: "inner", seed: 200 })([
              Test.test("from-inner")(Random.nextInt),
              Test.test({ label: "from-test", seed: 300 })(Random.nextInt)
            ])
          ])
        ]),
        { settings: { seed: 50 } }
      )
      assert.strictEqual(TestAnnotation.get(testOf(run, "from-run").annotations, TestAnnotation.seed), 50)
      assert.strictEqual(TestAnnotation.get(testOf(run, "from-outer").annotations, TestAnnotation.seed), 100)
      assert.strictEqual(TestAnnotation.get(testOf(run, "from-inner").annotations, TestAnnotation.seed), 200)
      assert.strictEqual(TestAnnotation.get(testOf(run, "from-test").annotations, TestAnnotation.seed), 300)
    })

    // K7
    yield* Test.test("a live test draws from the live generator and records no seed")(function*() {
      let seedExit: Exit.Exit<number> | undefined
      const run = yield* runSpec(
        Test.test({ label: "live", seed: 42, layer: TestServices.live })(function*() {
          yield* drawSample
          seedExit = yield* Effect.exit(TestRandom.seed)
        })
      )
      assert.deepStrictEqual(outcomes(run), { live: "Succeeded" })
      assert.isDefined(seedExit)
      assert.isTrue(Exit.isFailure(seedExit!))
      if (Exit.isFailure(seedExit!)) {
        assert.include(Cause.pretty(seedExit.cause), "not a TestRandom")
      }
      assert.isUndefined(TestAnnotation.get(testOf(run, "live").annotations, TestAnnotation.seed))
    })

    // K8
    yield* Test.suite("attempts of a seeded test")(function*() {
      const rows = [
        [
          "retries",
          (drawn: Array<ReadonlyArray<unknown>>) =>
            Test.test({ label: "t", seed: 99, retries: 2 })(function*() {
              drawn.push(yield* drawSample)
              if (drawn.length < 3) return yield* Effect.fail("retry")
            })
        ],
        [
          "repeats",
          (drawn: Array<ReadonlyArray<unknown>>) =>
            Test.test({ label: "t", seed: 99, repeats: 3 })(function*() {
              drawn.push(yield* drawSample)
            })
        ]
      ] as const

      for (const [kind, makeSpec] of rows) {
        yield* Test.test(`every attempt of a seeded test draws the same values across ${kind}`)(function*() {
          const drawn: Array<ReadonlyArray<unknown>> = []
          const run = yield* runSpec(makeSpec(drawn))
          assert.deepStrictEqual(outcomes(run), { t: "Succeeded" })
          assert.strictEqual(drawn.length, 3)
          assert.deepStrictEqual(drawn[1], drawn[0])
          assert.deepStrictEqual(drawn[2], drawn[0])
        })
      }
    })
  })

  yield* Test.suite("TestRandom operations")(function*() {
    // K5
    yield* Test.test({
      label: "values fed are drawn first: ints by nextInt, doubles by every other draw",
      seed: 123
    })(function*() {
      yield* TestRandom.feedInts(10, 20)
      yield* TestRandom.feedDoubles(0.25, 0.75, 0.5)

      assert.strictEqual(yield* Random.nextInt, 10)
      assert.strictEqual(yield* Random.next, 0.25)
      assert.strictEqual(yield* Random.nextBoolean, true)
      assert.strictEqual(yield* Random.nextIntBetween(0, 10), 5)
      assert.strictEqual(yield* Random.nextInt, 20)

      const expectedAfter = yield* Random.withSeed(Effect.all([Random.nextInt, Random.next]), 123)
      const actualAfter = yield* Effect.all([Random.nextInt, Random.next])
      assert.deepStrictEqual(actualAfter, expectedAfter)
    })

    // K6
    yield* Test.test({
      label: "TestRandom.setSeed draws what a generator of that seed draws, and TestRandom.seed reads the seed",
      seed: 1234
    })(function*() {
      assert.strictEqual(yield* TestRandom.seed, 1234)
      const first = yield* drawSample

      yield* TestRandom.setSeed(1234)
      assert.strictEqual(yield* TestRandom.seed, 1234)
      assert.deepStrictEqual(yield* drawSample, first)

      yield* TestRandom.setSeed(5678)
      assert.strictEqual(yield* TestRandom.seed, 5678)
      const expected = yield* Random.withSeed(drawSample, 5678)
      assert.deepStrictEqual(yield* drawSample, expected)
    })
  })
})
