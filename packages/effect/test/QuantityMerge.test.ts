import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual } from "@effect/vitest/utils"
import { Equal, pipe, Quantity, Result } from "effect"
import * as fc from "fast-check"

const Finance = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, "1": { "%": -2 } })
const Physics = Quantity.vocabulary({ m: { km: 3 }, s: {} })
const Rates = Quantity.vocabulary({ "1": { "%": -2, bp: -4 } })

const merged = (self: Quantity.Codec, that: Quantity.Codec) => Result.getOrThrow(Quantity.merge(self, that))
const failure = (result: Result.Result<unknown, Quantity.QuantityError>) => {
  assertTrue(Result.isFailure(result))
  return result.failure.message
}
// Two vocabularies are the same when they read and write the same tokens
const same = (a: Quantity.Codec, b: Quantity.Codec) =>
  JSON.stringify([...a.dimensions].sort()) === JSON.stringify([...b.dimensions].sort()) &&
  Object.keys(a.units).length === Object.keys(b.units).length &&
  Object.entries(a.units).every(([token, unit]) => b.units[token] !== undefined && Equal.equals(unit, b.units[token]))

describe("Quantity.merge", () => {
  it("unites units, in either style", () => {
    const both = merged(Finance, Physics)
    strictEqual(Quantity.format(Quantity.decodeUnsafe("2 k€/km", both)), "2 EUR·m^-1")
    assertTrue(same(Result.getOrThrow(pipe(Finance, Quantity.merge(Physics))), both))
    // typed units from both sides
    strictEqual(both.units["k€"], Finance.units["k€"])
    strictEqual(both.units.km, Physics.units.km)
  })

  it("accepts the same definition twice", () => {
    assertTrue(
      same(merged(Finance, Rates), Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, "1": { "%": -2, bp: -4 } }))
    )
  })

  it("never swallows a conflict", () => {
    const Other = Quantity.makeVocabulary({ EUR: { "k€": 6 } }).pipe(Result.getOrThrow)
    strictEqual(
      failure(Quantity.merge(Finance, Other)),
      "Invalid Vocabulary: symbol \"k€\" names EUR×10^3 and EUR×10^6"
    )
    // each side would write euros its own way: the result would depend on the order
    const Alias = Quantity.vocabulary({ EUR: { eur: 0 } })
    strictEqual(failure(Quantity.merge(Finance, Alias)), "Invalid Vocabulary: \"€\" and \"eur\" both write EUR")
    strictEqual(failure(Quantity.merge(Alias, Finance)), "Invalid Vocabulary: \"eur\" and \"€\" both write EUR")
    // an alias that does not change how euros are written merges
    const Extra = Quantity.vocabulary({ EUR: { "€": 0, eur: 0 } })
    assertTrue(Result.isSuccess(Quantity.merge(Finance, Extra)))
    const Clash = Quantity.makeVocabulary({ GBP: { EUR: 0 } }).pipe(Result.getOrThrow)
    strictEqual(failure(Quantity.merge(Finance, Clash)), "Invalid Vocabulary: symbol \"EUR\" names EUR and GBP")
  })

  it("keeps a codec's notation, and refuses two different notations", () => {
    const fr = Quantity.codec(Finance, Quantity.notations.fr)
    const both = merged(fr, Physics)
    strictEqual(Result.getOrThrow(Quantity.encode(Quantity.decodeUnsafe("1234.5 km", Physics), both)), "1 234,5 km")
    assertTrue(same(merged(Physics, fr), both))
    // with marks known at compile time this does not compile; built at runtime, it fails
    const en = Result.getOrThrow(Quantity.makeCodec(Physics, Quantity.notations.en))
    strictEqual(failure(Quantity.merge(fr, en)), "Invalid Vocabulary: the two codecs write numbers differently")
    assertTrue(Result.isSuccess(Quantity.merge(fr, Quantity.codec(Physics, Quantity.notations.fr))))
    // the same separators, grouped differently
    const indian = Result.getOrThrow(Quantity.makeCodec(Physics, Quantity.notations.in))
    strictEqual(
      failure(Quantity.merge(indian, Result.getOrThrow(Quantity.makeCodec(Finance, Quantity.notations.en)))),
      "Invalid Vocabulary: the two codecs write numbers differently"
    )
  })

  describe("laws", () => {
    const pool = [
      Finance,
      Physics,
      Rates,
      Quantity.vocabulary({}),
      Quantity.vocabulary({ m: {}, seat: {} }),
      Quantity.vocabulary({ EUR: { "k€": 3, "M€": 6 } }),
      Quantity.makeVocabulary({ EUR: { "k€": 6 } }).pipe(Result.getOrThrow)
    ]
    const vocabulary = fc.constantFrom(...pool)
    const both = (a: Quantity.Codec, b: Quantity.Codec) => Quantity.merge(a, b)
    const agree = (
      x: Result.Result<Quantity.Codec, Quantity.QuantityError>,
      y: Result.Result<Quantity.Codec, Quantity.QuantityError>
    ) => Result.isSuccess(x) ? Result.isSuccess(y) && same(x.success, y.success) : Result.isFailure(y)

    it("is commutative, idempotent, with the empty vocabulary as identity", () => {
      fc.assert(fc.property(vocabulary, vocabulary, (a, b) => {
        assertTrue(agree(both(a, b), both(b, a)))
        assertTrue(same(merged(a, a), a))
        assertTrue(same(merged(a, Quantity.vocabulary({})), a))
      }))
    })

    it("is associative, failures included", () => {
      fc.assert(fc.property(vocabulary, vocabulary, vocabulary, (a, b, c) => {
        const left = Result.flatMap(both(a, b), (ab) => both(ab, c))
        const right = Result.flatMap(both(b, c), (bc) => both(a, bc))
        assertTrue(agree(left, right))
      }))
    })
  })
})
