import { assert } from "@effect/vitest"

import { type Arbitrary, Cause, Effect, Schema, Stream } from "effect"

import {
  Test,
  TestAnnotation,
  type TestEvent,
  TestExecutor,
  TestProperty,
  type TestResult,
  type TestSettings
} from "effect/testing"

// Runs a spec of one test and returns how it ended
const endedOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => {
    const ended = events.filter((event) => event._tag === "TestEnded")
    assert.strictEqual(ended.length, 1)
    return ended[0] as TestEvent.TestEnded
  })

export default Test.register(function*() {
  yield* Test.suite("TestProperty")(function*() {
    yield* Test.test("a property that holds passes, drawing tuples and records")(function*() {
      const results = yield* Effect.forEach([
        Test.prop("tuple")([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a),
        Test.prop("record")({ list: Schema.Array(Schema.Int) }, ({ list }) => {
          assert.deepStrictEqual([...list].reverse().reverse(), list)
        }),
        Test.prop("generator")({ n: Schema.Int }, function*({ n }) {
          return (yield* Effect.succeed(n * 2)) % 2 === 0
        })
      ], (spec) => Effect.map(endedOf(spec), (ended) => ended.result._tag))
      assert.deepStrictEqual(results, ["Succeeded", "Succeeded", "Succeeded"])
    })

    yield* Test.test("a property that does not hold fails with the values it shrank to")(function*() {
      const cases = [
        Test.prop("returns false")([Schema.Int], ([n]) => n < 10),
        Test.prop("throws")({ n: Schema.Int }, ({ n }) => {
          assert.isBelow(n, 10)
        }),
        Test.prop("fails")({ n: Schema.Int }, ({ n }) => n < 10 ? Effect.void : Effect.fail("too big"))
      ]
      const shrunk = []
      const causes = []
      for (const spec of cases) {
        const ended = yield* endedOf(spec)
        assert.strictEqual(ended.result._tag, "Failed")
        const error = Cause.squash((ended.result as TestResult.Failure).cause)
        assert.instanceOf(error, TestProperty.CheckError)
        assert.strictEqual(error.result._tag, "Falsified")
        assert.match(error.message, /^Property falsified after \d+ run\(s\) and \d+ shrink\(s\)\n/)
        shrunk.push((error.result as Arbitrary.Falsified<unknown, unknown>).shrunkInput)
        causes.push(error.cause)
      }
      assert.deepStrictEqual(shrunk, [[10], { n: 10 }, { n: 10 }])
      // what the property failed with, for the input it shrank to
      assert.isUndefined(causes[0])
      assert.match(String(causes[1]), /^AssertionError: expected 10 to be below 10/)
      assert.strictEqual(causes[2], "too big")
    })

    yield* Test.test("the seed of the test replays the values a property drew")(function*() {
      const spec = Test.prop("p")([Schema.Array(Schema.Int)], ([list]) => list.length < 3)
      const first = yield* endedOf(spec)
      const seed = TestAnnotation.get(first.annotations, TestAnnotation.seed)
      assert.isNumber(seed)
      const replayed = yield* endedOf(Test.suite({ seed: seed! })([spec]))
      const resultOf = (ended: TestEvent.TestEnded) =>
        (Cause.squash((ended.result as TestResult.Failure).cause) as TestProperty.CheckError).result
      assert.deepStrictEqual(resultOf(replayed), resultOf(first))
    })

    yield* Test.test("check runs in any test, with the options it is given")(function*() {
      let runs = 0
      yield* TestProperty.check([Schema.Int], () => {
        runs++
      }, { runs: 7 })
      assert.strictEqual(runs, 7)
    })

    yield* Test.test("the settings of a test say how many values it tries")(function*() {
      let runs = 0
      const counting = Test.prop("p")([Schema.Int], () => {
        runs++
      })
      const counted = Effect.fnUntraced(function*(spec: Test.Spec<never>, settings?: TestSettings.Overrides) {
        runs = 0
        yield* Stream.runDrain(TestExecutor.stream(spec, { settings }))
        return runs
      })
      assert.strictEqual(yield* counted(counting, { runs: 20 }), 20)
      // the suite nearest to the test wins over its run's settings
      assert.strictEqual(yield* counted(Test.suite({ runs: 5 })([counting]), { runs: 20 }), 5)
      // and options given to check win over both
      const given = Test.test("t")(TestProperty.check([Schema.Int], () => {
        runs++
      }, { runs: 3 }))
      assert.strictEqual(yield* counted(Test.suite({ runs: 5 })([given])), 3)
    })

    yield* Test.test("the settings of a test say how far it shrinks")(function*() {
      const shrinksOf = Effect.fnUntraced(function*(spec: Test.Spec<never>) {
        const ended = yield* endedOf(spec)
        const error = Cause.squash((ended.result as TestResult.Failure).cause) as TestProperty.CheckError
        return (error.result as Arbitrary.Falsified<unknown, unknown>).shrinks
      })
      const failing = Test.prop({ label: "p", seed: 1 })([Schema.Int], ([n]) => n < 10)
      assert.isAbove(yield* shrinksOf(failing), 0)
      assert.strictEqual(yield* shrinksOf(Test.suite({ shrinks: 0 })([failing])), 0)
    })
  })
})
