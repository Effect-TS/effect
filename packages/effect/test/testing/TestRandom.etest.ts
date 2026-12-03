import { assert } from "@effect/vitest"

import { Effect, Exit, Random, Stream } from "effect"

import { Test, TestAnnotation, type TestEvent, TestExecutor, TestRandom, TestServices } from "effect/testing"

// Runs a spec of one test and returns how it ended
const endedOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => {
    const ended = events.filter((event) => event._tag === "TestEnded")
    assert.strictEqual(ended.length, 1)
    return ended[0] as TestEvent.TestEnded
  })

// A test that keeps the values it draws in `drawn`
const drawing = (drawn: Array<number>) =>
  Test.test("draws")(function*() {
    drawn.push(yield* Random.next, yield* Random.nextInt)
  })

export default Test.register(function*() {
  yield* Test.suite("TestRandom")(function*() {
    yield* Test.test("each test draws from a seed of its own, recorded on it, and Test.seed replays it")(function*() {
      const first: Array<number> = []
      const second: Array<number> = []
      const firstSeed = TestAnnotation.get((yield* endedOf(drawing(first))).annotations, TestAnnotation.seed)
      const secondSeed = TestAnnotation.get((yield* endedOf(drawing(second))).annotations, TestAnnotation.seed)
      assert.isNumber(firstSeed)
      assert.notStrictEqual(firstSeed, secondSeed)
      assert.notDeepEqual(first, second)
      const replayed: Array<number> = []
      const ended = yield* endedOf(Test.suite({ seed: firstSeed! })([drawing(replayed)]))
      assert.deepStrictEqual(replayed, first)
      assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.seed), firstSeed)
    })

    yield* Test.test("a test that draws nothing records no seed")(function*() {
      const ended = yield* endedOf(Test.test("draws nothing")(Effect.void))
      assert.isUndefined(TestAnnotation.get(ended.annotations, TestAnnotation.seed))
    })

    yield* Test.test("the seed nearest to a test wins")(function*() {
      const drawn: Array<number> = []
      const spec = Test.suite({ label: "s", seed: 1 })([Test.suite({ seed: 2 })([drawing(drawn)])])
      const ended = yield* endedOf(spec)
      assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.seed), 2)
    })

    yield* Test.test("values fed are drawn first, ints by nextInt and doubles by every other draw")(function*() {
      yield* TestRandom.feedInts(7, 8)
      yield* TestRandom.feedDoubles(0.5, 0.99)
      assert.strictEqual(yield* Random.nextInt, 7)
      assert.strictEqual(yield* Random.next, 0.5)
      assert.strictEqual(yield* Random.nextIntBetween(0, 9), 9)
      assert.strictEqual(yield* Random.nextInt, 8)
    })

    yield* Test.test("setSeed draws what a generator of that seed draws")(function*() {
      yield* TestRandom.setSeed(42)
      assert.strictEqual(yield* TestRandom.seed, 42)
      const reseeded = [yield* Random.next, yield* Random.next]
      const fresh = yield* Effect.provideServiceEffect(
        Effect.all([Random.next, Random.next]),
        Random.Random,
        TestRandom.make(42)
      )
      assert.deepStrictEqual(reseeded, fresh)
    })

    yield* Test.test({ label: "live tests draw from the live generator", local: TestServices.live })(function*() {
      const exit = yield* Effect.exit(TestRandom.seed)
      assert.isTrue(Exit.hasDies(exit))
    })
  })
})
