import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Duration, Equal, Quantity, QuantityPoint, QuantitySI, Result } from "effect"
import * as fc from "fast-check"
import { assertUndefined, defined } from "./utils/outcome.ts"

const u = QuantitySI.units
const { divideUnit: div, multiplyUnit: mul, powUnit: pow } = Quantity
const read = (text: string) => Quantity.decodeUnsafe(text, QuantitySI.vocabulary)
const equal = (a: Quantity.Unit, b: Quantity.Unit) =>
  assertTrue(Quantity.UnitEquivalence(a, b), `${Quantity.formatUnit(a)} ≠ ${Quantity.formatUnit(b)}`)

describe("QuantitySI", () => {
  it("names derived units consistently with their definitions", () => {
    equal(u.N, div(mul(u.kg, u.m), pow(u.s, 2)))
    equal(u.J, mul(u.N, u.m))
    equal(u.W, div(u.J, u.s))
    equal(u.Pa, div(u.N, pow(u.m, 2)))
    equal(u.C, mul(u.A, u.s))
    equal(u.V, div(u.W, u.A))
    equal(u["Ω"], div(u.V, u.A))
    equal(u.Hz, Quantity.invertUnit(u.s))
    equal(u.L, pow(Quantity.makeUnit(u.m.dimension, -1), 3))
    equal(u.ha, pow(Quantity.makeUnit(u.m.dimension, 2), 2))
    equal(u.kWh, mul(u.kW, u.h))
    equal(u.Wh, mul(u.W, u.h))
    equal(u.bar, Quantity.makeUnit(u.Pa.dimension, 5))
    equal(u.F, div(u.C, u.V))
    equal(u.S, Quantity.invertUnit(u["Ω"]))
    equal(u.Wb, mul(u.V, u.s))
    equal(u.T, div(u.Wb, pow(u.m, 2)))
    equal(u.H, div(u.Wb, u.A))
    equal(u.lx, div(u.lm, pow(u.m, 2)))
    equal(u.Gy, div(u.J, u.kg))
    equal(u.Sv, u.Gy)
    equal(u.Bq, u.Hz)
    equal(u.kat, div(Quantity.makeUnit(u.mmol.dimension), u.s))
  })

  it("does not name the number 1: plain numbers are written without a unit", () => {
    strictEqual(Result.getOrThrow(Quantity.encode(read("0.5"), QuantitySI.vocabulary)), "0.5")
    assertTrue(Result.isFailure(Quantity.decode("1 rad", QuantitySI.vocabulary)))
  })

  it("defines the non-SI units by their exact legal values", () => {
    const exactly = (symbol: string, text: string) => assertTrue(Equal.equals(read(`1 ${symbol}`), read(text)), symbol)
    exactly("in", "2.54 cm")
    exactly("ft", "12 in")
    exactly("yd", "3 ft")
    exactly("mi", "1760 yd")
    exactly("nmi", "1852 m")
    exactly("lb", "0.45359237 kg")
    exactly("lb", "16 oz")
    exactly("d", "24 h")
    exactly("h", "60 min")
    exactly("kWh", "3.6 MJ")
    exactly("L", "1000 mL")
    exactly("t", "1000 kg")
  })

  it("reads back every symbol it writes", () => {
    const symbols = Object.keys(u)
    const decimal = fc.tuple(fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }), fc.integer({ min: 0, max: 4 }))
      .map(([digits, scale]) => BigDecimal.make(digits, scale))
    fc.assert(fc.property(decimal, fc.constantFrom(...symbols), (amount, symbol) => {
      const q = read(`${BigDecimal.format(amount)} ${symbol}`)
      strictEqual(Quantity.formatUnit(q.unit), Quantity.formatUnit((u as Record<string, Quantity.Unit>)[symbol]))
      assertTrue(
        Equal.equals(
          Quantity.decodeUnsafe(Result.getOrThrow(Quantity.encode(q, QuantitySI.vocabulary)), QuantitySI.vocabulary),
          q
        )
      )
    }))
  })

  it("converts Durations exactly, both ways", () => {
    fc.assert(fc.property(fc.bigInt({ min: -(10n ** 18n), max: 10n ** 18n }), (nanos) => {
      const duration = Duration.nanos(nanos)
      const time = defined(QuantitySI.fromDuration(duration))
      assertTrue(Equal.equals(time, Quantity.make(BigDecimal.make(nanos, 9), u.s)))
      assertTrue(Duration.equals(defined(QuantitySI.toDuration(time)), duration))
    }))
    assertUndefined(QuantitySI.fromDuration(Duration.infinity))
    // a third of a second is no whole number of nanoseconds
    assertUndefined(
      QuantitySI.toDuration(
        Quantity.make(
          BigDecimal.fromBigInt(1n),
          div(u.s, defined(Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(3n), Quantity.one))))
        )
      )
    )
    assertUndefined(QuantitySI.toDuration(Quantity.make(BigDecimal.fromStringUnsafe("0.5"), u.ns)))
    assertTrue(
      Duration.equals(
        defined(QuantitySI.toDuration(Quantity.make(BigDecimal.fromBigInt(2n), u.h))),
        Duration.hours(2)
      )
    )
  })

  it("puts the temperature scales at their fixed points", () => {
    const c = (s: string) => QuantityPoint.make(BigDecimal.fromStringUnsafe(s), QuantitySI.celsius)
    const f = (s: string) => QuantityPoint.make(BigDecimal.fromStringUnsafe(s), QuantitySI.fahrenheit)
    assertTrue(Equal.equals(c("0"), f("32")))
    assertTrue(Equal.equals(c("100"), f("212")))
    assertTrue(Equal.equals(c("-40"), f("-40")))
    assertTrue(Equal.equals(c("-273.15"), QuantityPoint.make(BigDecimal.fromBigInt(0n), QuantitySI.kelvin)))
    assertTrue(
      Quantity.equals(QuantityPoint.difference(c("30"), f("68")), read("10 K") as Quantity.Quantity<{ readonly K: 1 }>)
    )
  })
})

describe("QuantitySI compacting", () => {
  it("only changes the prefix, never the system of units, and never the value", () => {
    const symbols = Object.keys(u)
    const decimal = fc.tuple(fc.bigInt({ min: 1n, max: 10n ** 12n }), fc.integer({ min: 0, max: 6 }))
      .map(([digits, scale]) => BigDecimal.make(digits, scale))
    fc.assert(fc.property(decimal, fc.constantFrom(...symbols), (amount, symbol) => {
      const q = read(`${BigDecimal.format(amount)} ${symbol}`)
      const compact = Quantity.toCompact(q, QuantitySI.vocabulary)
      assertTrue(Equal.equals(compact, q))
      // the factors differ by a power of ten: same numerator and denominator
      strictEqual(compact.unit.numerator, q.unit.numerator)
      strictEqual(compact.unit.denominator, q.unit.denominator)
      assertTrue(Result.isSuccess(Quantity.encode(compact, QuantitySI.vocabulary)))
    }))
    strictEqual(
      Result.getOrThrow(
        Quantity.encode(Quantity.toCompact(read("1609.344 m"), QuantitySI.vocabulary), QuantitySI.vocabulary)
      ),
      "1.609344 km"
    )
    strictEqual(
      Result.getOrThrow(
        Quantity.encode(Quantity.toCompact(read("5280 ft"), QuantitySI.vocabulary), QuantitySI.vocabulary)
      ),
      "5280 ft"
    )
  })
})

describe("Quantity.decompose", () => {
  const { h, min, s, ft } = u
  const inch = u.in
  it("splits into whole parts and an exact rest that sum back to the quantity, each with its sign", () => {
    const decimal = fc.tuple(fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }), fc.integer({ min: 0, max: 4 }))
      .map(([digits, scale]) => BigDecimal.make(digits, scale))
    fc.assert(fc.property(decimal, (amount) => {
      const q = Quantity.make(amount, s)
      const parts = defined(Quantity.decompose(q, [h, min, s]))
      assertTrue(Equal.equals(Quantity.sumAll(parts), q))
      for (const [i, part] of parts.entries()) {
        const sign = Quantity.sign(part)
        assertTrue(sign === 0 || sign === Quantity.sign(q))
        if (i < parts.length - 1) assertTrue(BigDecimal.isInteger(part.amount))
      }
    }))
  })
  it("reads feet and inches, refuses units that do not decrease or an inexact rest", () => {
    const parts = defined(Quantity.decompose(Quantity.make(BigDecimal.fromBigInt(70n), inch), [ft, inch]))
    deepStrictEqual(parts.map((p) => Result.getOrThrow(Quantity.encode(p, QuantitySI.vocabulary))), ["5 ft", "10 in"])
    assertTrue(!Quantity.isDefined(Quantity.decompose(Quantity.make(BigDecimal.fromBigInt(70n), inch), [inch, ft])))
    assertTrue(!Quantity.isDefined(Quantity.decompose(Quantity.make(BigDecimal.fromBigInt(1n), u.m), [ft, inch]))) // 1 m is 3 ft and 428/127 in
  })
})
