/**
 * Partial operations return their value or the reason they have none, by its meaning, with nothing allocated.
 */
import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Duration, Option, Quantity, QuantityPoint, QuantitySI, Result } from "effect"

const { m, s, min, h, km } = QuantitySI.units
const n = (text: string) => BigDecimal.fromStringUnsafe(text)
const metres = (text: string) => Quantity.make(n(text), m)
const seconds = (text: string) => Quantity.make(n(text), s)
const zero = metres("0")
const isReason = (outcome: unknown, reason: Quantity.Undefined) => strictEqual(outcome, reason)

describe("Quantity outcomes", () => {
  it("division by zero: the value does not exist", () => {
    isReason(Quantity.divide(metres("1"), seconds("0")), "division-by-zero")
    isReason(Quantity.pow(zero, -1), "division-by-zero")
    isReason(Quantity.ratio(metres("1"), zero), "division-by-zero")
    isReason(Quantity.divideRounded(metres("1"), seconds("0"), { scale: 2, mode: "half-even" }), "division-by-zero")
    isReason(Quantity.ratioRounded(metres("1"), zero, { scale: 2, mode: "half-even" }), "division-by-zero")
    isReason(Quantity.divideAndRemainder(metres("1"), zero), "division-by-zero")
    isReason(Quantity.remainder(metres("1"), zero), "division-by-zero")
    isReason(
      Quantity.prorate(metres("10"), { part: 1, whole: 0, quantum: metres("1"), mode: "half-even" }),
      "division-by-zero"
    )
    isReason(Quantity.allocate(metres("10"), { ratios: [0, 0], quantum: metres("1") }), "division-by-zero")
  })

  it("non-terminating: the exact value has no finite decimal", () => {
    isReason(Quantity.divide(metres("1"), seconds("3")), "non-terminating")
    isReason(Quantity.pow(metres("3"), -1), "non-terminating")
    isReason(Quantity.ratio(metres("1"), metres("3")), "non-terminating")
    isReason(Quantity.convert(Quantity.make(n("1"), min), h), "non-terminating")
    isReason(Quantity.decompose(metres("1"), [QuantitySI.units.ft, QuantitySI.units.in]), "non-terminating")
    // 1 °F is -17.2222… °C
    isReason(
      QuantityPoint.convert(QuantityPoint.makeUnsafe(n("1"), QuantitySI.fahrenheit), QuantitySI.celsius),
      "non-terminating"
    )
  })

  it("out of domain: an argument the operation is not defined for", () => {
    isReason(Quantity.defineUnit(zero), "out-of-domain")
    isReason(Quantity.toScale(1.5), "out-of-domain")
    isReason(Quantity.round(metres("1"), { quantum: zero, mode: "half-even" }), "out-of-domain")
    isReason(Quantity.floor(metres("1"), metres("-1")), "out-of-domain")
    isReason(Quantity.timesNumber(metres("1"), Number.NaN), "out-of-domain")
    isReason(Quantity.allocate(metres("10"), { ratios: [1, -1], quantum: metres("1") }), "out-of-domain")
    isReason(Quantity.allocate(metres("10.5"), { ratios: [1, 1], quantum: metres("1") }), "out-of-domain")
    isReason(Quantity.split(metres("10"), { parts: 0, quantum: metres("1") }), "out-of-domain")
    isReason(Quantity.partition(metres("10"), { breakpoints: [metres("5"), metres("2")] }), "out-of-domain")
    isReason(Quantity.decompose(metres("1"), [m, km]), "out-of-domain")
  })

  it("out of range: a result past what a value holds", () => {
    isReason(QuantitySI.fromDuration(Duration.infinity), "out-of-range")
    isReason(QuantitySI.toDuration(seconds("0.0000000005")), "out-of-range")
  })

  it("values are returned as they are, and convert to Option and Result", () => {
    const speed = Quantity.divide(metres("10"), seconds("4"))
    assertTrue(Quantity.isDefined(speed))
    deepStrictEqual(Quantity.toOption(speed), Option.some(speed))
    deepStrictEqual(Quantity.toOption(Quantity.divide(metres("1"), seconds("0"))), Option.none())
    deepStrictEqual(
      Quantity.toResult(Quantity.divide(metres("1"), seconds("3"))),
      Result.fail("non-terminating" as const)
    )
    deepStrictEqual(Quantity.toResult(speed), Result.succeed(speed))
  })
})
