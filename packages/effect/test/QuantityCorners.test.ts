import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual, throws } from "@effect/vitest/utils"
import { type BigDecimal, Option, Quantity, Result } from "effect"

const V = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {} })
const q = (s: string) => Quantity.parseUnsafe(s, V)
const isQuantityError = (error: unknown): undefined => {
  assertTrue(Quantity.isQuantityError(error), String(error))
}
const failsWith = (input: string, text: string) => {
  const result = Quantity.parse(input, V)
  assertTrue(Result.isFailure(result), input)
  assertTrue(result.failure.message.includes(text), result.failure.message)
}

describe("Quantity corner cases", () => {
  it("divides with remainder at any signs, truncating toward zero", () => {
    const show = (x: string, y: string) =>
      Option.getOrThrow(Option.map(
        Quantity.divideAndRemainder(q(x), q(y)),
        ([n, r]) => `${n} r ${Quantity.format(r)}`
      ))
    strictEqual(show("7 €", "2 €"), "3 r 1 EUR")
    strictEqual(show("-7 €", "2 €"), "-3 r -1 EUR")
    strictEqual(show("7 €", "-2 €"), "-3 r 1 EUR")
    strictEqual(show("-7 €", "-2 €"), "3 r -1 EUR")
    strictEqual(show("-7.5 €", "2 k€"), "0 r -7.5 EUR")
  })

  it("never reads a prototype property as a choice or a unit", () => {
    const W = Quantity.vocabulary({ EUR: { "k€": 3 }, constructor: {}, toString: {} })
    const p = Quantity.profile(W, { unit: { EUR: "k€" } })
    strictEqual(Result.getOrThrow(Quantity.formatWith(Quantity.parseUnsafe("2 constructor", W), p)), "2 constructor")
    assertTrue(Result.isFailure(Quantity.parse("1 hasOwnProperty", V)))
  })

  it("refuses an unknown rounding mode everywhere", () => {
    const mode = "banker" as BigDecimal.RoundingMode
    throws(() => Quantity.round(q("5 €"), { quantum: q("1 €"), mode }), isQuantityError)
    throws(() => Quantity.divideRounded(q("5 €"), q("3 €"), { scale: 2, mode }), isQuantityError)
    throws(() => Quantity.ratioRounded(q("5 €"), q("3 €"), { scale: 2, mode }), isQuantityError)
    throws(
      () => Quantity.prorate(q("5 €"), { part: 1, whole: 3, quantum: q("1 €"), mode }),
      isQuantityError
    )
  })

  it("refuses a range whose minimum exceeds its maximum", () => {
    throws(() => Quantity.clamp(q("5 €"), { minimum: q("10 €"), maximum: q("1 €") }), isQuantityError)
    throws(() => Quantity.between(q("5 €"), { minimum: q("10 €"), maximum: q("1 €") }), isQuantityError)
  })

  it("bounds the exponents it reads, failing instead of throwing", () => {
    failsWith("1e99999999999999999999 €", "exponent")
    failsWith("1e999999999 €", "exponent")
    failsWith("1e-999999999 €", "exponent")
    failsWith("1×10^999999999 €", "exponent")
    assertTrue(Result.isSuccess(Quantity.parse("1e1000 €", V)))
    assertTrue(Result.isSuccess(Quantity.parse("1e-1000 €", V)))
  })

  it("says what is wrong after an amount", () => {
    failsWith("5. €", "invalid amount")
    failsWith("200 000 €", "digit groups need a profile")
  })
})
