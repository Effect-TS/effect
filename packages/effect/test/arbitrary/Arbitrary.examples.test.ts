import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect } from "effect"

const arbitrary = Arbitrary.Constant<string>("generated")

describe("Arbitrary examples", () => {
  it.effect("checks examples in order before generation and counts them toward runs", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const result = yield* Arbitrary.checkEffect(arbitrary, (input) => {
        seen.push(input)
        return true
      }, { examples: ["first", "second"], runs: 3, concurrency: 3 })

      assert.deepStrictEqual(seen, ["first", "second", "generated"])
      assert.deepStrictEqual(result, { _tag: "Passed", runs: 3, discards: 0 })
    }))

  it.effect("stops after the run limit when examples fill it", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const examples = ["first"]
      Object.defineProperty(examples, 1, {
        get: () => assert.fail("Read past the run limit")
      })
      const result = yield* Arbitrary.checkEffect(arbitrary, (input) => {
        seen.push(input)
        return true
      }, { examples, runs: 1 })

      assert.deepStrictEqual(seen, ["first"])
      assert.deepStrictEqual(result, { _tag: "Passed", runs: 1, discards: 0 })
    }))

  it.effect("reports and replays the first failing example", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const examples = ["first", "bad", "skipped"]
      const property = (input: string) => {
        seen.push(input)
        return input === "bad" ? Effect.fail("invalid input") : Effect.succeed(true)
      }
      const result = yield* Arbitrary.checkEffect(arbitrary, property, { examples, concurrency: 3 })
      assert.deepStrictEqual(seen, ["first", "bad"])
      if (result._tag !== "Falsified") return assert.fail("Expected the example to falsify the property")
      assert.deepStrictEqual(result, {
        _tag: "Falsified",
        initialInput: "bad",
        shrunkInput: "bad",
        failure: { _tag: "PropertyError", error: "invalid input" },
        runs: 2,
        discards: 0,
        shrinks: 0,
        replay: result.replay
      })

      seen.length = 0
      const replayed = yield* Arbitrary.checkEffect(arbitrary, property, { examples, replay: result.replay })
      assert.deepStrictEqual(seen, ["bad"])
      assert.deepStrictEqual(replayed, { ...result, runs: 1 })
      const missing = yield* Arbitrary.checkEffect(arbitrary, property, { replay: result.replay })
      assert.deepStrictEqual(missing, { _tag: "ReplayMismatch", reason: "ExampleUnavailable" })
    }))

  it.effect("replays a generated failure without rerunning examples", () =>
    Effect.gen(function*() {
      const property = (input: string) => input === "example"
      const result = yield* Arbitrary.checkEffect(arbitrary, property, { examples: ["example"], runs: 2, seed: 1 })
      if (result._tag !== "Falsified") return assert.fail("Expected generated input to falsify the property")
      assert.strictEqual(result.runs, 2)
      assert.strictEqual(result.initialInput, "generated")

      const replayed = yield* Arbitrary.checkEffect(arbitrary, property, {
        get examples() {
          return assert.fail("Generated replay read the examples")
        },
        replay: result.replay
      })
      assert.deepStrictEqual(replayed, { ...result, runs: 1 })
    }))
})
