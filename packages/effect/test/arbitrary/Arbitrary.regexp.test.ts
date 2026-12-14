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
      /^(?:a|b|a{6}){2,4}$/,
      /^(?<word>aba{2,3}?|bbab{2})$/,
      /^(?:a*)*$/,
      /^(?:aa){0}$/,
      /^(?:a|bb)+(?:a|bbb){1,3}$/,
      /^(?:|a{2,})(?:|b{2,})$/,
      /^a{0,2}(?:|b{4,})$/,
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

  it.effect("revisits a fixed-count alternative when it starts to fit", () =>
    Effect.gen(function*() {
      const compiled = Regexp.compile(/^(?:a{10000}|x)$/)!
      for (
        const [length, expected] of [[5_000, undefined], [1, "x"], [10_000, "a".repeat(10_000)], [1, "x"]] as const
      ) {
        const values = yield* Arbitrary.sampleEffect(exactPattern(compiled, length), { count: 1, seed: 1 })
        assert.deepStrictEqual(values, [expected])
      }
    }))

  it.effect("preserves gaps between lengths for large fixed and bounded repetitions", () =>
    Effect.gen(function*() {
      for (
        const [pattern, lengths] of [
          [/^(?:a{128}|b{130}){3}$/, [384, 386, 388, 390]],
          [/^(?:a{128}|b{130}){2,3}$/, [256, 258, 260, 384, 386, 388, 390]]
        ] as const
      ) {
        const compiled = Regexp.compile(pattern)!
        const attainable = new Set<number>(lengths)
        for (const length of [255, 256, 257, 258, 259, 260, 261, 384, 385, 386, 387, 388, 389, 390, 391]) {
          const [value] = yield* Arbitrary.sampleEffect(exactPattern(compiled, length), { count: 1, seed: 1 })
          assert.strictEqual(value?.length, attainable.has(length) ? length : undefined)
          if (value !== undefined) assert.isTrue(pattern.test(value))
        }
      }
    }))

  it.effect("preserves holes between the sums of sparse alternatives", () =>
    Effect.gen(function*() {
      const long = "b".repeat(4_096)
      const compiled = Regexp.compile(new RegExp(`^(?:a|${long})(?:c|${long})$`))!
      for (const length of [2, 4_096, 4_097, 8_191, 8_192, 3]) {
        const [value] = yield* Arbitrary.sampleEffect(exactPattern(compiled, length), { count: 1, seed: 1 })
        assert.strictEqual(value?.length, [2, 4_097, 8_192].includes(length) ? length : undefined)
      }
    }))

  it("shrinks to the first valid length split and matching alternatives", () => {
    const compiled = Regexp.compile(/^(?:zz|b|a)(?:x|yy|ww)$/)!
    assert.deepStrictEqual(compiled.shrink("zzx", 3), ["byy"])
  })

  it("returns each shrink candidate once across Unicode alternatives", () => {
    const compiled = Regexp.compile(/^(?:[\uf900]|\u{10100}|aaa)$/u)!
    const candidates = compiled.shrink("aaa", 0)
    assert.deepStrictEqual(candidates, [...new Set(candidates)])
  })

  it.effect("keeps seeded generation and shrinking independent of earlier size requests", () =>
    Effect.gen(function*() {
      const pattern = /^(?:ab|cdef)*$/
      const shared = Regexp.compile(pattern)!
      for (const length of [8, 256, 258, 514, 4, 257, 256]) {
        const fresh = Regexp.compile(pattern)!
        const sample = (compiled: Regexp.Compiled) =>
          Arbitrary.sampleEffect(exactPattern(compiled, length), { seed: 42, count: 3 })
        const values = yield* sample(shared)
        assert.deepStrictEqual(values, yield* sample(fresh))
        for (const value of values) {
          assert.strictEqual(value?.length, length % 2 === 0 ? length : undefined)
          if (value !== undefined) assert.deepStrictEqual(shared.shrink(value, 0), fresh.shrink(value, 0))
        }
      }
    }))
})
