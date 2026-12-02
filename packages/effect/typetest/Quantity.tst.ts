import { BigDecimal, Dimension, pipe, Quantity, Schema } from "effect"
import type { Option, Result } from "effect"
import { describe, expect, it } from "tstyche"

const EUR = Quantity.makeUnit(Dimension.make("EUR"))
const seat = Quantity.makeUnit(Dimension.make("seat"))
const m = Quantity.makeUnit(Dimension.make("m"))
const amount = BigDecimal.fromBigInt(1n)
const euros = Quantity.make(amount, EUR)
const metres = Quantity.make(amount, m)
const seats = Quantity.make(amount, seat)
const parsed = Quantity.parseUnsafe("1 EUR", { dimensions: ["EUR"] })

describe("Quantity", () => {
  it("computes the dimension of products and quotients", () => {
    expect(euros).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    const price = Quantity.make(amount, Quantity.divideUnit(EUR, seat))
    expect(price).type.toBe<Quantity.Quantity<{ readonly EUR: 1; readonly seat: -1 }>>()
    expect(Quantity.multiply(price, seats)).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.divide(euros, seats)).type.toBe<
      Option.Option<Quantity.Quantity<{ readonly EUR: 1; readonly seat: -1 }>>
    >()
    expect(Quantity.powUnit(m, 2)).type.toBe<Quantity.Unit<{ readonly m: 2 }>>()
    expect(Quantity.one).type.toBe<Quantity.Unit<{}>>()
  })

  it("accepts operands of one dimension", () => {
    expect(Quantity.sum(euros, Quantity.make(amount, Quantity.makeUnit(Dimension.make("EUR"), 3)))).type.toBe<
      Quantity.Quantity<{ readonly EUR: 1 }>
    >()
    expect(euros.pipe(Quantity.subtract(euros))).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.convert(euros, Quantity.makeUnit(Dimension.make("EUR"), 3))).type.toBe<
      Quantity.Quantity<{ readonly EUR: 1 }>
    >()
    expect(Quantity.isLessThan(euros, euros)).type.toBe<boolean>()
    expect(Quantity.clamp(euros, { minimum: euros, maximum: euros })).type.toBe<
      Quantity.Quantity<{ readonly EUR: 1 }>
    >()
    expect(Quantity.makeReducerSum(EUR).combineAll([euros])).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
  })

  it("rejects operands of different dimensions", () => {
    expect(Quantity.sum).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.subtract).type.not.toBeCallableWith(euros, Quantity.make(amount, Quantity.divideUnit(EUR, seat)))
    expect(Quantity.convert).type.not.toBeCallableWith(euros, m)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.min).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.clamp).type.not.toBeCallableWith(euros, { minimum: metres, maximum: metres })
    expect(Quantity.sum).type.not.toBeCallableWith(euros, parsed)
    expect(Quantity.makeReducerSum(EUR).combine).type.not.toBeCallableWith(euros, metres)
  })

  it("infers the dimension of an inline constructor call in either position", () => {
    type R = Quantity.Quantity<{ readonly EUR: 1 }>
    const kilo = Quantity.makeUnit(Dimension.make("EUR"), 3)
    const fresh = () => Quantity.make(amount, kilo)
    expect(Quantity.sum(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.sum(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.sum(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.sum(fresh(), euros)).type.toBe<R>()
    expect(Quantity.subtract(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.subtract(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.subtract(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.subtract(fresh(), euros)).type.toBe<R>()
    expect(Quantity.min(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.min(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.min(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.min(fresh(), euros)).type.toBe<R>()
    expect(Quantity.max(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.max(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.max(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.max(fresh(), euros)).type.toBe<R>()
    expect(Quantity.convert(Quantity.make(amount, kilo), EUR)).type.toBe<R>()
    expect(Quantity.convert(euros, Quantity.makeUnit(Dimension.make("EUR"), 3))).type.toBe<R>()
    expect(Quantity.convert(Quantity.make(amount, kilo), Quantity.makeUnit(Dimension.make("EUR"), -3))).type.toBe<R>()
    expect(Quantity.isLessThan(Quantity.make(amount, kilo), euros)).type.toBe<boolean>()
    expect(Quantity.isGreaterThanOrEqualTo(euros, Quantity.make(amount, kilo))).type.toBe<boolean>()
    expect(Quantity.clamp(Quantity.make(amount, kilo), { minimum: euros, maximum: euros })).type.toBe<R>()
    expect(Quantity.between(Quantity.make(amount, kilo), { minimum: euros, maximum: euros })).type.toBe<boolean>()
    expect(Quantity.sum(Quantity.make(amount, kilo))(euros)).type.toBe<R>()
    expect(pipe(Quantity.make(amount, kilo), Quantity.sum(euros))).type.toBe<R>()
  })

  it("rejects mismatched operands in either position", () => {
    const perSeat = Quantity.make(amount, Quantity.divideUnit(EUR, seat))
    expect(Quantity.sum).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.sum).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.sum).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.sum).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.sum).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.sum).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.subtract).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.subtract).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.min).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.min).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.min).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.min).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.min).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.min).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.max).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.max).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.max).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.max).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.max).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.max).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.isLessThan).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.convert).type.not.toBeCallableWith(metres, EUR)
    expect(Quantity.convert).type.not.toBeCallableWith(Quantity.make(amount, m), EUR)
    expect(Quantity.convert).type.not.toBeCallableWith(parsed, EUR)
    expect(Quantity.clamp).type.not.toBeCallableWith(metres, { minimum: euros, maximum: euros })
    expect(Quantity.between).type.not.toBeCallableWith(euros, { minimum: metres, maximum: metres })
    expect(Quantity.sum(euros)).type.not.toBeCallableWith(metres)
    expect(Quantity.sum(euros)).type.not.toBeCallableWith(perSeat)
  })

  it("keeps runtime dimensions wide until refined", () => {
    expect(parsed).type.toBe<Quantity.Quantity<Dimension.Exponents>>()
    expect(euros).type.toBeAssignableTo<Quantity.Quantity>()
    expect(parsed).type.not.toBeAssignableTo<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.refine(parsed, Dimension.make("EUR"))).type.toBe<
      Result.Result<Quantity.Quantity<{ readonly EUR: 1 }>, Quantity.QuantityError>
    >()
    const Price = Schema.Quantity.pipe(Schema.refine(Quantity.hasDimension(Dimension.make("EUR"))))
    expect<typeof Price.Type>().type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
  })
})
