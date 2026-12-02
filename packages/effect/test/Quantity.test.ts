import { describe, it } from "@effect/vitest"
import { assertNone, assertTrue, strictEqual, throws } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Equal, Hash, Quantity, Result } from "effect"

const EUR = Dimension.make("EUR")
const finance: Quantity.Vocabulary = {
  dimensions: ["m", "l", "s", "seat"],
  symbols: {
    "€": Quantity.makeUnit(EUR),
    "k€": Quantity.makeUnit(EUR, 3),
    "%": Quantity.makeUnit(Dimension.dimensionless, -2),
    "bp": Quantity.makeUnit(Dimension.dimensionless, -4)
  }
}
const unit = Quantity.parseUnitUnsafe(finance)
const fmt = (input: string) => Quantity.formatUnit(unit(input))
const q = (amount: string, u: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), unit(u))

describe("Quantity", () => {
  it("reads units through the vocabulary", () => {
    strictEqual(fmt("k€"), "EUR×10^3")
    strictEqual(fmt("%"), "1×10^-2")
    // a rate keeps the amount's dimension
    strictEqual(fmt("€·bp"), "EUR×10^-4")
    strictEqual(fmt("k€/seat"), "EUR·seat^-1×10^3")
    strictEqual(fmt("l/m²"), "l·m^-2")
    strictEqual(fmt("1/s"), "s^-1")
    for (const [a, b] of [["m²", "m^2"], ["m^2", "m·m"], ["m*m", "m·m"], ["m⁻¹", "m^-1"], ["m¹⁰", "m^10"]]) {
      assertTrue(Equal.equals(unit(a), unit(b)), `${a} = ${b}`)
    }
    // `€/m²` times `m²` is `€`
    assertTrue(Equal.equals(Quantity.multiplyUnit(unit("€/m²"), unit("m²")), unit("€")))
    assertTrue(Equal.equals(Quantity.powUnit(unit("k€"), 0), Quantity.one))
  })

  it("refuses unknown tokens, ambiguous division, and invalid vocabularies", () => {
    for (
      const input of ["", "mm", "k$", "m · s", "a/b·c", "m/s/s", "m/s·s", "1·m", "m/1", "m^1_0", "m^+2", "m⁻", "m^2^2"]
    ) {
      assertTrue(Result.isFailure(Quantity.parseUnit(input, finance)), input)
    }
    const result = Quantity.parseUnit("mm", finance)
    assertTrue(Result.isFailure(result))
    assertTrue(Quantity.isQuantityError(result.failure))
    strictEqual(result.failure.input, "mm")
    strictEqual(result.failure.message, `Invalid Unit "mm": unknown unit "mm"`)
    assertTrue(Result.isFailure(Quantity.parseUnit("m³", { dimensions: [], symbols: { "m³": unit("l") } })))
    assertTrue(Result.isFailure(Quantity.parseUnit("a b", { dimensions: ["a b"] })))
    throws(() => Quantity.makeUnit(EUR, 0.5), (error) => {
      assertTrue(Quantity.isQuantityError(error))
    })
  })

  it("compares quantities by denoted value", () => {
    const a = q("1.5", "k€")
    const b = q("1500", "€")
    assertTrue(Equal.equals(a, b))
    strictEqual(Hash.hash(a), Hash.hash(b))
    assertTrue(!Equal.equals(q("1", "m"), q("1", "l")))
    assertTrue(!Equal.equals(q("1", "€"), q("2", "€")))
    strictEqual(Quantity.format(a), "1.5 EUR×10^3")
  })

  it("converts exactly between units of one dimension", () => {
    const euros = Result.getOrThrow(Quantity.convert(q("1.25", "k€"), unit("€")))
    strictEqual(BigDecimal.format(euros.amount), "1250")
    const rate = Result.getOrThrow(Quantity.convert(q("0.25", "%"), unit("bp")))
    strictEqual(BigDecimal.format(rate.amount), "25")
    assertTrue(Result.isFailure(Quantity.convert(q("1", "€"), unit("m"))))
  })

  it("adds and subtracts in the first operand's unit", () => {
    const total = Result.getOrThrow(Quantity.sum(q("1", "k€"), q("250", "€")))
    strictEqual(Quantity.format(total), "1.25 EUR×10^3")
    const rest = Result.getOrThrow(Quantity.subtract(q("1", "k€"), q("250", "€")))
    strictEqual(Quantity.format(rest), "0.75 EUR×10^3")
    const mismatch = Quantity.sum(q("1", "€"), q("1", "m"))
    assertTrue(Result.isFailure(mismatch))
    strictEqual(mismatch.failure.message, "dimension mismatch: EUR and m")
    assertTrue(Equal.equals(Quantity.negate(q("2", "€")), q("-2", "€")))
  })

  it("multiplies and divides amounts with their units", () => {
    strictEqual(Quantity.format(Quantity.multiply(q("40", "€/seat"), q("12", "seat"))), "480 EUR")
    const perSeat = Quantity.divide(q("480", "€"), q("12", "seat"))
    assertTrue(perSeat._tag === "Some" && Equal.equals(perSeat.value, q("40", "€/seat")))
    assertNone(Quantity.divide(q("1", "€"), q("0", "seat")))
  })
})
