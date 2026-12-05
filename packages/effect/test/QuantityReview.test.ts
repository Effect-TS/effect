import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Quantity, QuantityCompiler, Result } from "effect"

const written = (r: Result.Result<string, Quantity.QuantityError>) =>
  Result.match(r, { onSuccess: (s) => s, onFailure: (e) => `failure: ${e.message}` })

describe("Quantity review findings", () => {
  it("compound reading keeps the forms read without it", () => {
    const Money = Quantity.vocabulary({ EUR: { "€": 0 } })
    const codec = Result.getOrThrow(Quantity.makeCodec(Money, { read: { compound: true, unitBefore: true } }))
    for (const text of ["€ 12.50", "-€ 12.50", "1.5 × 10^3 €"]) {
      assertTrue(Result.isSuccess(Quantity.decode(text, codec)), text)
    }
  })

  it("a compiled writer writes the symbol chosen, as the interpreted one does", () => {
    const Money = Quantity.vocabulary({ USD: { "$": 0, "US$": 0 } })
    const make = () => Result.getOrThrow(Quantity.makeCodec(Money, { unit: { USD: "US$" } }))
    const interpreted = make()
    const compiled = make()
    QuantityCompiler.compile(compiled)
    const q = Quantity.make(BigDecimal.fromStringUnsafe("12.5"), Money.units["$"])
    strictEqual(written(Quantity.encode(q, compiled)), written(Quantity.encode(q, interpreted)))
  })

  it("a compiled writer keeps the integer digits with a negative minimum precision", () => {
    const Money = Quantity.vocabulary({ EUR: { "€": 0 } })
    const options = { group: ",", precision: { scale: 2, mode: "half-even", minimum: -2 } } as const
    const interpreted = Quantity.makeCodec(Money, options)
    const compiled = Quantity.makeCodec(Money, options)
    if (Result.isFailure(interpreted) || Result.isFailure(compiled)) return // refused: nothing to compile
    QuantityCompiler.compile(compiled.success)
    const q = Quantity.make(BigDecimal.fromBigInt(1000n), Money.units["€"])
    strictEqual(written(Quantity.encode(q, compiled.success)), written(Quantity.encode(q, interpreted.success)))
  })

  it("a paired codec writes only what its decoder reads back", () => {
    const Wide = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
    const Narrow = Quantity.vocabulary({ EUR: { "€": 0 } })
    const q = Quantity.make(BigDecimal.fromBigInt(5n), Wide.units["€"])
    // preferring a symbol the decoder lacks
    const prefers = Quantity.codec(Wide, { unit: { EUR: "k€" } })
    const pair = Quantity.codec(prefers, Narrow)
    const text = Quantity.encode(q, pair)
    assertTrue(Result.isFailure(text) || Result.isSuccess(Quantity.decode(text.success, pair)))
    // writing a symbol the decoder lacks
    const bare = Quantity.vocabulary({ EUR: {} })
    const pair2 = Quantity.codec(Narrow, bare)
    const text2 = Quantity.encode(q, pair2)
    assertTrue(Result.isFailure(text2) || Result.isSuccess(Quantity.decode(text2.success, pair2)), written(text2))
  })

  it("merges codecs whose precisions differ only in key order", () => {
    const Money = Quantity.vocabulary({ EUR: { "€": 0 } })
    const a = Result.getOrThrow(Quantity.makeCodec(Money, { precision: { scale: 2, mode: "half-even" } }))
    const b = Result.getOrThrow(
      Quantity.makeCodec(Quantity.vocabulary({ m: {} }), { precision: { mode: "half-even", scale: 2 } })
    )
    assertTrue(Result.isSuccess(Quantity.merge(a, b)))
  })

  it("merge finds a unit written with two symbols past the interning limits", () => {
    // Past the interning limit, equal units of two vocabularies are different objects
    for (let i = 0; i < 5000; i++) Dimension.make(`filler${i}` as "filler")
    const a = Result.getOrThrow(Quantity.makeVocabulary({ Xyz: { a: 0 } }))
    const b = Result.getOrThrow(Quantity.makeVocabulary({ Xyz: { b: 0 } }))
    assertTrue(Result.isFailure(Quantity.merge(a, b)))
  })
})
