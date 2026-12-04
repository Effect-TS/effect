import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect } from "effect"
import * as Model from "effect/internal/arbitrary/model"
import * as Regexp from "effect/internal/arbitrary/regexp"

const alphabet = ["a", "b", "😀"]
const words: Array<string> = []
const enumerate = (prefix: string) => {
  words.push(prefix)
  for (const character of alphabet) {
    if (prefix.length + character.length <= 8) enumerate(prefix + character)
  }
}
enumerate("")

const exactPattern = (compiled: Regexp.Compiled, length: number): Arbitrary.Arbitrary<string | undefined> =>
  Object.create(Arbitrary.Constant(undefined), {
    gen: { value: Model.makeGenerator(0, (state) => Model.makeSample(compiled.generate(state, length, length))) }
  })

describe("incremental regular expression lengths", () => {
  for (
    const pattern of [
      /^(?:aa|bbb)*$/,
      /^(?:a?|bb){2,4}$/,
      /^(?:a*)*$/,
      /^(?:aa){0}$/,
      /^(?:a|bb)+(?:a|bbb){1,3}$/,
      /^a+(?:ba+)*$/,
      /^(?:😀|aa){1,3}$/u,
      /^(?:a|(?:😀)?){2,4}$/u,
      /^(?:a{3}|😀😀)$/u
    ]
  ) {
    it.effect(`matches all attainable lengths for ${pattern}`, () =>
      Effect.gen(function*() {
        const expected = new Set(words.filter((word) => pattern.test(word)).map((word) => word.length))
        // Reuse one compiled pattern while requests grow and then revisit shorter lengths.
        const compiled = Regexp.compile(pattern)!
        for (const length of [0, 1, 2, 4, 8, 3, 0, 7, 5, 6]) {
          const arbitrary = exactPattern(compiled, length)
          const values = yield* Arbitrary.sampleEffect(arbitrary, { count: 8, seed: 1 })
          for (const value of values) {
            assert.strictEqual(value !== undefined, expected.has(length), `length ${length}`)
            if (value !== undefined) {
              assert.strictEqual(value.length, length)
              assert.isTrue(pattern.test(value))
            }
          }
        }
      }))
  }

  it.effect("retains sparse lengths across packed-word boundaries", () =>
    Effect.gen(function*() {
      const pattern = /^(?:a{31}|b{32}|a{63}|b{64}|a{96})$/
      const compiled = Regexp.compile(pattern)!
      const attainable = new Set([31, 32, 63, 64, 96])
      for (const length of [0, 31, 32, 33, 63, 64, 65, 96, 95, 31, 32, 1]) {
        const values = yield* Arbitrary.sampleEffect(exactPattern(compiled, length), { count: 4, seed: 1 })
        for (const value of values) {
          assert.strictEqual(value !== undefined, attainable.has(length))
          if (value !== undefined) {
            assert.strictEqual(value.length, length)
            assert.isTrue(pattern.test(value))
          }
        }
      }
    }))
})
