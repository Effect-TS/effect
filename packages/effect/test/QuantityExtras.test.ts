import { describe, it } from "@effect/vitest"
import { assertFalse, assertTrue, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Quantity, Result, Schema } from "effect"
import { TestSchema } from "effect/testing"
import * as fc from "fast-check"
import { defined } from "./utils/outcome.ts"

const m = Dimension.make("m")
const units = [-3, -2, 0, 3].map((scale) => Quantity.makeUnit(m, scale as 0))
const decimal = fc.tuple(fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }), fc.integer({ min: 0, max: 6 }))
  .map(([digits, scale]) => BigDecimal.make(digits, scale))
const length = fc.tuple(decimal, fc.constantFrom(...units)).map(([amount, unit]) => Quantity.make(amount, unit))
const inMetres = (q: Quantity.Quantity) => BigDecimal.multiply(q.amount, BigDecimal.make(1n, -q.unit.scale))
const percent = Quantity.makeUnit(Dimension.dimensionless, -2)

describe("Quantity tolerances", () => {
  it("equalsWithin is |a - b| <= |t|, exactly", () => {
    fc.assert(fc.property(length, length, length, (a, b, t) => {
      const expected = BigDecimal.isLessThanOrEqualTo(
        BigDecimal.abs(BigDecimal.subtract(inMetres(a), inMetres(b))),
        BigDecimal.abs(inMetres(t))
      )
      strictEqual(Quantity.equalsWithin(a, b, t), expected)
      strictEqual(Quantity.equalsWithin(b, t)(a), expected)
    }))
  })

  it("equalsWithinRelative is 2|a - b| <= |r| (|a| + |b|), exactly", () => {
    fc.assert(fc.property(length, length, decimal, (a, b, r) => {
      const x = inMetres(a)
      const y = inMetres(b)
      const expected = BigDecimal.isLessThanOrEqualTo(
        BigDecimal.multiply(BigDecimal.fromBigInt(2n), BigDecimal.abs(BigDecimal.subtract(x, y))),
        BigDecimal.multiply(
          BigDecimal.multiply(BigDecimal.abs(r), BigDecimal.make(1n, 2)),
          BigDecimal.sum(BigDecimal.abs(x), BigDecimal.abs(y))
        )
      )
      strictEqual(Quantity.equalsWithinRelative(a, b, Quantity.make(r, percent)), expected)
    }))
  })
})

describe("Quantity schema extras", () => {
  const EUR = Quantity.makeUnit(Dimension.make("EUR"))
  const euros = (amount: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), EUR)
  const valid = (schema: Schema.Codec<Quantity.Quantity, Quantity.Quantity>, value: Quantity.Quantity) =>
    Result.isSuccess(Schema.decodeUnknownResult(schema)(value))

  it("checks bounds and signs", () => {
    const Price = Schema.Quantity.check(
      Schema.isPositiveQuantity(),
      Schema.isLessThanOrEqualToQuantity(euros("100"))
    )
    assertTrue(valid(Price, euros("12.5")))
    assertFalse(valid(Price, euros("0")))
    assertFalse(valid(Price, euros("100.01")))
    assertTrue(valid(Schema.Quantity.check(Schema.isNonNegativeQuantity()), euros("0")))
    const Range = Schema.Quantity.check(Schema.isBetweenQuantity({ minimum: euros("1"), maximum: euros("2") }))
    assertTrue(valid(Range, euros("1.5")))
    assertFalse(valid(Range, euros("2.5")))
  })

  it("reads and writes an amount whose unit the schema fixes", () => {
    const kEUR = Quantity.makeUnit(Dimension.make("EUR"), 3)
    const Price = Schema.QuantityFromAmount(EUR)
    const read = Schema.decodeUnknownSync(Price)("12.50")
    assertTrue(Quantity.equals(read, euros("12.5")))
    strictEqual(Schema.encodeSync(Price)(Quantity.make(BigDecimal.fromStringUnsafe("1.5"), kEUR)), "1500")
    assertFalse(Result.isSuccess(Schema.decodeUnknownResult(Price)("12,50")))
  })

  it("generates values for every schema, within the bounds of its checks", async () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    const ft = defined(Quantity.defineUnit(Quantity.make(BigDecimal.fromStringUnsafe("0.3048"), m)))
    const metres = (amount: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), m)
    await new TestSchema.Asserts(Schema.QuantityFromAmount(EUR)).arbitrary().verifyGeneration()
    await new TestSchema.Asserts(Schema.QuantityFromAmount(EUR).check(Schema.isPositiveQuantity())).arbitrary()
      .verifyGeneration()
    await new TestSchema.Asserts(Schema.Quantity.check(Schema.isPositiveQuantity())).arbitrary().verifyGeneration()
    // bounds in two units, one of them inexact in the other: generated in feet, rounded inwards
    await new TestSchema.Asserts(
      Schema.Quantity.check(
        Schema.isBetweenQuantity({ minimum: Quantity.make(BigDecimal.fromBigInt(1n), ft), maximum: metres("1") })
      )
    ).arbitrary().verifyGeneration()
    await new TestSchema.Asserts(
      Schema.Quantity.check(Schema.isGreaterThanQuantity(metres("5")), Schema.isLessThanQuantity(metres("5.001")))
    ).arbitrary().verifyGeneration()
  })
})
