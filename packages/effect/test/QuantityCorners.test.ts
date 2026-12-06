import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual, throws } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Order, Quantity, Result } from "effect"
import { defined } from "./utils/outcome.ts"

const V = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {} })
const q = (s: string) => Quantity.decodeUnsafe(s, V)
// Quantities in euros, typed: operations on one dimension take only known ones
const eur = (s: string) => Result.getOrThrow(Quantity.refine(q(s), Dimension.make("EUR")))
const isQuantityError = (error: unknown): undefined => {
  assertTrue(Quantity.isQuantityError(error), String(error))
}
const failsWith = (input: string, text: string) => {
  const result = Quantity.decode(input, V)
  assertTrue(Result.isFailure(result), input)
  assertTrue(result.failure.message.includes(text), result.failure.message)
}

describe("Quantity corner cases", () => {
  it("divides with remainder at any signs, truncating toward zero", () => {
    const show = (x: string, y: string) => {
      const [n, r] = defined(Quantity.divideAndRemainder(eur(x), eur(y)))
      return `${n} r ${Quantity.format(r)}`
    }
    strictEqual(show("7 €", "2 €"), "3 r 1 EUR")
    strictEqual(show("-7 €", "2 €"), "-3 r -1 EUR")
    strictEqual(show("7 €", "-2 €"), "-3 r 1 EUR")
    strictEqual(show("-7 €", "-2 €"), "3 r -1 EUR")
    strictEqual(show("-7.5 €", "2 k€"), "0 r -7.5 EUR")
  })

  it("never reads a prototype property as a choice or a unit", () => {
    const W = Quantity.vocabulary({ EUR: { "k€": 3 }, constructor: {}, toString: {} })
    const p = Quantity.codec(W, { unit: { EUR: "k€" } })
    strictEqual(Result.getOrThrow(Quantity.encode(Quantity.decodeUnsafe("2 constructor", W), p)), "2 constructor")
    assertTrue(Result.isFailure(Quantity.decode("1 hasOwnProperty", V)))
  })

  it("refuses an unknown rounding mode everywhere", () => {
    const mode = "banker" as BigDecimal.RoundingMode
    // an unknown mode is not typed: a defect
    throws(() => Quantity.round(eur("5 €"), { quantum: eur("1 €"), mode }), isQuantityError)
    throws(() => Quantity.divideRounded(eur("5 €"), eur("3 €"), { scale: 2, mode }), isQuantityError)
    throws(() => Quantity.ratioRounded(eur("5 €"), eur("3 €"), { scale: 2, mode }), isQuantityError)
    throws(
      () => Quantity.prorate(eur("5 €"), { part: 1, whole: 3, quantum: eur("1 €"), mode }),
      isQuantityError
    )
  })

  it("treats a range whose minimum exceeds its maximum as Order does, without throwing", () => {
    const range = { minimum: eur("10 €"), maximum: eur("1 €") }
    for (const x of ["0 €", "5 €", "20 €"]) {
      strictEqual(Quantity.format(Quantity.clamp(eur(x), range)), "1 EUR")
      strictEqual(Quantity.between(eur(x), range), false)
    }
    // the same as Order.clamp and Order.isBetween on the amounts
    strictEqual(Order.clamp(Order.Number)(5, { minimum: 10, maximum: 1 }), 1)
    strictEqual(Order.isBetween(Order.Number)(5, { minimum: 10, maximum: 1 }), false)
  })

  it("bounds the exponents it reads, failing instead of throwing", () => {
    failsWith("1e99999999999999999999 €", "exponent")
    failsWith("1e999999999 €", "exponent")
    failsWith("1e-999999999 €", "exponent")
    failsWith("1×10^999999999 €", "exponent")
    assertTrue(Result.isSuccess(Quantity.decode("1e10000 €", V)))
    assertTrue(Result.isSuccess(Quantity.decode("1e-10000 €", V)))
  })

  it("says what is wrong after an amount", () => {
    failsWith("5. €", "invalid amount")
    failsWith("200 000 €", "digit groups need a codec")
  })

  // A zero has no magnitude: however far its exponent, it is zero, and no operation on it fails for that exponent
  it("rounds a zero written with any number of decimals", () => {
    const far = Quantity.make(BigDecimal.make(0n, 2_000_000), Quantity.makeUnit(Dimension.make("m")))
    const thirds = Quantity.divideUnit(
      Quantity.makeUnit(Dimension.make("m")),
      defined(Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(3n), Quantity.one)))
    )
    const r = Quantity.convertRounded(far as any, thirds as any, { scale: 2, mode: "half-even" })
    strictEqual(r.amount.value, 0n)
    const d = defined(Quantity.divideRounded(far, q("3 €"), { scale: 2, mode: "half-even" }))
    strictEqual(d.amount.value, 0n)
  })

  it("holds a zero whose exponent passes the bound as zero", () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    const zero = Quantity.make(BigDecimal.make(0n, -(2 ** 51)), m)
    const milli = Quantity.makeUnit(Dimension.make("m"), -3)
    // in millimetres its exponent would be 2^51 + 3: still zero
    const r = defined(Quantity.convert(zero, milli))
    strictEqual(r.amount.value, 0n)
    strictEqual(Quantity.sign(Quantity.multiply(zero, Quantity.make(BigDecimal.fromBigInt(3n), milli))), 0)
  })

  it("returns out-of-range for a power past the exponent bound", () => {
    strictEqual<unknown>(Quantity.pow(q("1 k€"), 562949953421312), "out-of-range")
    // trailing zeros of the amount: its exponent past the bound
    strictEqual<unknown>(Quantity.pow(q("1000 €"), 562949953421312), "out-of-range")
    strictEqual<unknown>(Quantity.pow(q("1000 €"), -562949953421312), "out-of-range")
  })
})
