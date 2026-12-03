/**
 * The nominal use, end to end: an invoice read from JSON, computed exactly with dimensions
 * checked at compile time, rounded once, split over months, and written for a French reader.
 */
import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Quantity, Result, Schema } from "effect"
import { defined } from "./utils/outcome.ts"

// What the application talks about: euros, seats, and rates in percent
const Billing = Quantity.vocabulary({ EUR: { "€": 0 }, seat: {}, "1": { "%": -2 } })
const french = Quantity.codec(Billing, {
  ...Quantity.notations.fr,
  precision: { EUR: { scale: 2, mode: "half-even" } }
})

// Each field read from text and refined to its dimension: from here on, types carry the dimensions
const EUR = Dimension.make("EUR")
const seat = Dimension.make("seat")
const Amount = <D extends Dimension.Exponents>(dimension: Dimension.Dimension<D>) =>
  Schema.QuantityFromString(french).pipe(Schema.refine(Quantity.hasDimension(dimension)))
const Line = Schema.Struct({
  price: Amount(Dimension.divide(EUR, seat)),
  seats: Amount(seat),
  discount: Amount(Dimension.dimensionless),
  vat: Amount(Dimension.dimensionless)
})

describe("an invoice, end to end", () => {
  it("reads, computes, rounds, splits and writes", () => {
    const line = Schema.decodeUnknownSync(Line)({
      price: "36,90 €/seat",
      seats: "40 seat",
      discount: "12,5 %",
      vat: "20 %"
    })

    // €/seat × seat is €: the seat cancels, the compiler knows it
    const gross = Quantity.multiply(line.price, line.seats)
    const net = Quantity.subtract(gross, Quantity.multiply(gross, line.discount))
    const total = Quantity.sum(net, Quantity.multiply(net, line.vat))
    // Exact until now; rounded once, to the cent, by an explicit mode
    const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), Billing.units["€"])
    const due = defined(Quantity.round(total, { quantum: cent, mode: "half-even" }))

    const write = (q: Quantity.Quantity) => Result.getOrThrow(Quantity.encode(q, french))
    strictEqual(write(gross), "1\u202F476,00 €")
    strictEqual(write(due), "1\u202F549,80 €")

    // Billed over three months, to the cent, the parts summing to the total exactly
    const months = defined(Quantity.allocate(due, { ratios: [1, 1, 1], quantum: cent }))
    deepStrictEqual(months.map(write), ["516,60 €", "516,60 €", "516,60 €"])
    strictEqual(write(Quantity.sumAll([months[0], ...months.slice(1)])), write(due))

    // @ts-expect-error euros per seat are not euros
    void (() => Quantity.sum(line.price, due))
  })
})

describe("Quantity: exchange rates are quantities, not unit factors", () => {
  it("converts currencies through a dated rate, checked by dimension", () => {
    const EUR = Quantity.makeUnit(Dimension.make("EUR"))
    const USD = Quantity.makeUnit(Dimension.make("USD"))
    const rate = Quantity.make(BigDecimal.fromStringUnsafe("1.0825"), Quantity.divideUnit(USD, EUR))
    const price = Quantity.make(BigDecimal.fromStringUnsafe("200"), EUR)
    const dollars = Quantity.multiply(price, rate) // EUR × USD/EUR: Quantity<{ USD: 1 }>
    assertTrue(Quantity.equals(dollars, Quantity.make(BigDecimal.fromStringUnsafe("216.5"), USD)))
    // back through the inverse rate, exactly when it has a finite decimal, explicitly rounded otherwise
    const back = Quantity.divide(dollars, rate)
    assertTrue(Quantity.isDefined(back) && Quantity.equals(back, price))
    // @ts-expect-error a currency is not a unit of another: no rate, no conversion
    void (() => Quantity.convert(price, USD))
    // @ts-expect-error euros and dollars do not add
    void (() => Quantity.sum(price, dollars))
  })
})
