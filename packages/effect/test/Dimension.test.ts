import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual, strictEqual, throws } from "@effect/vitest/utils"
import { Dimension, Equal, Hash, Result } from "effect"
import * as fc from "fast-check"

const $ = Dimension.parseUnsafe

const arb = fc
  .dictionary(fc.constantFrom("a", "b", "c", "m", "s"), fc.integer({ min: -4, max: 4 }))
  .map(Dimension.fromExponents)

describe("Dimension", () => {
  it("keeps a canonical normal form", () => {
    const perSeat = Dimension.divide(Dimension.make("EUR"), Dimension.make("seat"))
    deepStrictEqual(perSeat.exponents, [["EUR", 1], ["seat", -1]])
    strictEqual(Dimension.format(perSeat), "EUR·seat^-1")
    strictEqual(Dimension.exponent(perSeat, "seat"), -1)
    strictEqual(Dimension.exponent(perSeat, "m"), 0)
    strictEqual(Dimension.format(Dimension.dimensionless), "1")
    assertTrue(Equal.equals(Dimension.fromExponents({ m: 2, s: 0 }), $("m·m")))
    assertTrue(Equal.equals($("m^2"), $("m·m")))
    assertTrue(Dimension.isDimensionless($("m^0")))
  })

  it("cancels a rate", () => {
    const seat = Dimension.make("seat")
    const cents = Dimension.make("Cents")
    assertTrue(Equal.equals(Dimension.multiply(seat, Dimension.divide(cents, seat)), cents))
    assertTrue(Equal.equals(Dimension.multiply($("Poste"), $("Cents·Poste^-1")), cents))
  })

  it("forms an abelian group with equal dimensions hashing equally", () => {
    fc.assert(fc.property(arb, arb, arb, (a, b, c) => {
      const { dimensionless: one, multiply: mul } = Dimension
      assertTrue(Equal.equals(mul(a, b), mul(b, a)))
      assertTrue(Equal.equals(mul(mul(a, b), c), mul(a, mul(b, c))))
      assertTrue(Equal.equals(mul(one, a), a))
      assertTrue(Equal.equals(mul(a, Dimension.invert(a)), one))
      for (const name of ["a", "m", "x"]) {
        strictEqual(Dimension.exponent(mul(a, b), name), Dimension.exponent(a, name) + Dimension.exponent(b, name))
        strictEqual(Dimension.exponent(Dimension.pow(a, -3), name), -3 * Dimension.exponent(a, name) || 0)
      }
      assertTrue(Equal.equals(Dimension.pow(a, 2), mul(a, a)))
      strictEqual(Hash.hash(mul(a, b)), Hash.hash(mul(b, a)))
    }))
  })

  it("orders dimensions consistently with equality", () => {
    fc.assert(fc.property(arb, arb, (a, b) => {
      strictEqual(Dimension.Order(a, b) === 0, Equal.equals(a, b))
      strictEqual(Dimension.Order(a, b), -Dimension.Order(b, a) || 0)
    }))
    strictEqual(Dimension.Order($("a"), $("a·b")), -1)
    strictEqual(Dimension.Order($("a^-1"), $("a")), -1)
    strictEqual(Dimension.Order($("a·c"), $("b")), -1)
  })

  it("reduces by product", () => {
    const factors = ["EUR", "seat^-1", "month^-1", "month"].map($)
    assertTrue(Equal.equals(Dimension.ReducerMultiply.combineAll(factors), $("EUR·seat^-1")))
    assertTrue(Equal.equals(Dimension.ReducerMultiply.combineAll([]), Dimension.dimensionless))
  })

  it("parses its own format back", () => {
    fc.assert(fc.property(arb, (a) => {
      assertTrue(Equal.equals($(Dimension.format(a)), a))
    }))
  })

  it("rejects invalid names, exponents, and separators", () => {
    for (
      const input of ["", " a", "m · s", "a·", "^2", "m^", "m^+2", "m^1_0", "m^2^3", "1·m", "m²", "a/b", "a*b"]
    ) {
      assertTrue(Result.isFailure(Dimension.parse(input)), input)
    }
    const result = Dimension.parse("m^x")
    assertTrue(Result.isFailure(result))
    assertTrue(Dimension.isDimensionError(result.failure))
    strictEqual(result.failure.input, "m^x")
    strictEqual(result.failure.message, `Invalid Dimension "m^x": invalid exponent "x"`)
    for (const name of ["", "1", "a·b", "a b", "m²", "(m)"]) {
      throws(() => Dimension.make(name), (error) => {
        assertTrue(Dimension.isDimensionError(error))
      })
    }
    throws(() => Dimension.fromExponents({ m: 0.5 }))
    throws(() => Dimension.pow(Dimension.make("m"), Number.MAX_SAFE_INTEGER + 1))
  })
})
