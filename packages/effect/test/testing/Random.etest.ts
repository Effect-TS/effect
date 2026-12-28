import { Cause, Effect, type Exit, Random } from "effect"
import { Assert, Test, TestAnnotation, TestRandom, TestServices } from "effect/testing"
import { TestReport } from "effect/testing/runner"
import { outcomes } from "./support.ts"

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
      const report = yield* Test.run(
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
      const a = Assert.present(TestReport.test(report, ["s", "a"]))
      const b = Assert.present(TestReport.test(report, ["s", "b"]))
      const seedA = TestAnnotation.get(a.annotations, TestAnnotation.seed)
      const seedB = TestAnnotation.get(b.annotations, TestAnnotation.seed)
      Assert.strictEquals(seedA, seenSeeds.a)
      Assert.strictEquals(seedB, seenSeeds.b)
      Assert.defined(seedA)
      Assert.defined(seedB)
      Assert.notStrictEquals(seedA, seedB)
    })

    // K2
    yield* Test.test("the seed option replays the values a test drew")(function*() {
      let first: ReadonlyArray<unknown> = []
      const run1 = yield* Test.run(
        Test.test("draws")(function*() {
          first = yield* drawSample
        })
      )
      const draws1 = Assert.present(TestReport.test(run1, ["draws"]))
      const recorded = Assert.present(TestAnnotation.get(draws1.annotations, TestAnnotation.seed))

      let second: ReadonlyArray<unknown> = []
      const run2 = yield* Test.run(
        Test.test({ label: "draws", seed: recorded })(function*() {
          second = yield* drawSample
        })
      )
      Assert.equals(second, first)
      const draws2 = Assert.present(TestReport.test(run2, ["draws"]))
      Assert.strictEquals(TestAnnotation.get(draws2.annotations, TestAnnotation.seed), recorded)
    })

    // K3
    yield* Test.test("a test that draws nothing records no seed")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("silent")(Effect.void),
          Test.test({ label: "seeded-silent", seed: 42 })(function*() {
            Assert.strictEquals(yield* TestRandom.seed, 42)
          })
        ])
      )
      const silent = TestReport.test(report, ["s", "silent"])
      const seededSilent = TestReport.test(report, ["s", "seeded-silent"])
      Assert.defined(silent?.result)
      Assert.defined(seededSilent?.result)
      Assert.isUndefined(TestAnnotation.get(silent.annotations, TestAnnotation.seed))
      Assert.isUndefined(TestAnnotation.get(seededSilent.annotations, TestAnnotation.seed))
    })

    // K4
    yield* Test.test("the seed nearest to a test wins")(function*() {
      const report = yield* Test.run(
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
      Assert.equals(
        TestReport.tests(report).map((
          test
        ) => [test.labels.join(" › "), TestAnnotation.get(test.annotations, TestAnnotation.seed)]),
        [
          ["root › from-run", 50],
          ["root › outer › from-outer", 100],
          ["root › outer › inner › from-inner", 200],
          ["root › outer › inner › from-test", 300]
        ]
      )
    })

    // K7
    yield* Test.test("a live test draws from the live generator and records no seed")(function*() {
      let seedExit: Exit.Exit<number> | undefined
      const report = yield* Test.run(
        Test.test({ label: "live", seed: 42, layer: TestServices.live })(function*() {
          yield* drawSample
          seedExit = yield* Effect.exit(TestRandom.seed)
        })
      )
      Assert.equals(outcomes(report), { live: "Succeeded" })
      Assert.isExitFailure(seedExit)
      Assert.includes(Cause.pretty(seedExit.cause), "not a TestRandom")
      const live = Assert.present(TestReport.test(report, ["live"]))
      Assert.isUndefined(TestAnnotation.get(live.annotations, TestAnnotation.seed))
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
          const report = yield* Test.run(makeSpec(drawn))
          Assert.equals(outcomes(report), { t: "Succeeded" })
          Assert.strictEquals(drawn.length, 3)
          Assert.equals(drawn[1], drawn[0])
          Assert.equals(drawn[2], drawn[0])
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

      Assert.strictEquals(yield* Random.nextInt, 10)
      Assert.strictEquals(yield* Random.next, 0.25)
      Assert.isTrue(yield* Random.nextBoolean)
      Assert.strictEquals(yield* Random.nextIntBetween(0, 10), 5)
      Assert.strictEquals(yield* Random.nextInt, 20)

      const expectedAfter = yield* Random.withSeed(Effect.all([Random.nextInt, Random.next]), 123)
      const actualAfter = yield* Effect.all([Random.nextInt, Random.next])
      Assert.equals(actualAfter, expectedAfter)
    })

    yield* Test.test("reseeding preserves queued draws and starts the new sequence after them")(function*() {
      yield* Random.next
      yield* TestRandom.feedInts(5)
      yield* TestRandom.feedDoubles(0.25)
      yield* TestRandom.setSeed(123)
      yield* TestRandom.setSeed(456)
      Assert.strictEquals(yield* Random.nextInt, 5)
      Assert.strictEquals(yield* Random.next, 0.25)
      Assert.equals(yield* drawSample, yield* Random.withSeed(drawSample, 456))
    })

    // K6
    yield* Test.test({
      label: "TestRandom.setSeed draws what a generator of that seed draws, and TestRandom.seed reads the seed",
      seed: 1234
    })(function*() {
      Assert.strictEquals(yield* TestRandom.seed, 1234)
      const first = yield* drawSample

      yield* TestRandom.setSeed(1234)
      Assert.strictEquals(yield* TestRandom.seed, 1234)
      Assert.equals(yield* drawSample, first)

      yield* TestRandom.setSeed(5678)
      Assert.strictEquals(yield* TestRandom.seed, 5678)
      const expected = yield* Random.withSeed(drawSample, 5678)
      Assert.equals(yield* drawSample, expected)
    })
  })
})
