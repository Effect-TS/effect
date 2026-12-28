import * as Effect from "effect/Effect"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import * as TestProperty from "effect/testing/TestProperty"
import * as TestRandom from "effect/testing/TestRandom"
import assert from "node:assert/strict"

// Keep the same generation and body in the first two cases. The third
// additionally materializes the evaluation's stream on every attempt.
const make = (mode: "ambient" | "isolated" | "draw") => {
  const random = Effect.runSync(TestRandom.make(123))
  let count = 0
  let sum = 0
  const observe = (value: number) => {
    count++
    sum = (sum + value) | 0
  }
  const check = TestProperty.check(
    [Schema.Int],
    ([n]) => mode === "draw" ? Effect.map(Random.nextInt, (x) => observe(n ^ x)) : Effect.sync(() => observe(n)),
    { seed: "runtimeperf", size: 20, runs: 100 }
  )
  const program = mode === "ambient" ? check : Effect.provideService(check, Random.Random, random)
  return {
    run() {
      count = sum = 0
      Effect.runSync(program)
      return sum
    },
    validate(result: unknown) {
      assert.equal(count, 100)
      assert.equal(result, mode === "draw" ? -226173642 : -1426)
    }
  }
}

export const ambient = () => make("ambient")
export const isolated = () => make("isolated")
export const draw = () => make("draw")
