import { describe, it } from "@effect/vitest"
import { BigDecimal, Equal, Hash, Option, Rational } from "effect"
import { Assert } from "effect/testing"
import * as fc from "fast-check"
import { inspect } from "node:util"

const $ = Rational.fromStringUnsafe
const third = $("1/3")
const one = Rational.fromBigInt(1n)
const zero = Rational.fromBigInt(0n)

const assertRational = (actual: Rational.Rational, numerator: bigint, denominator: bigint) => {
  Assert.strictEquals(actual.numerator, numerator)
  Assert.strictEquals(actual.denominator, denominator)
}

describe("Rational", () => {
  it("make normalizes to a canonical form and rejects a zero denominator", () => {
    assertRational(Rational.makeUnsafe(6n, -4n), -3n, 2n)
    assertRational(Rational.makeUnsafe(0n, -7n), 0n, 1n)
    assertRational(Rational.makeUnsafe(-10n, -5n), 2n, 1n)
    Assert.some(Rational.make(2n, 6n), third)
    Assert.isNone(Rational.make(1n, 0n))
    Assert.strictEquals(
      Assert.throws(() => Rational.makeUnsafe(1n, 0n), RangeError).message,
      "Denominator must be non-zero"
    )

    Assert.isTrue(Rational.isRational(third))
    Assert.isFalse(Rational.isRational(BigDecimal.fromBigInt(1n)))
    Assert.isFalse(Rational.isRational("1/3"))
  })

  it("arithmetic is exact, so a third times three is exactly one", () => {
    Assert.equals(Rational.multiply(third, Rational.fromBigInt(3n)), one)
    Assert.isTrue(Rational.equals(Rational.sumAll([third, third, third]), one))
    Assert.equals(Rational.sum(third, $("1/6")), $("1/2"))
    Assert.equals(Rational.subtract(one, third), $("2/3"))
    Assert.equals(Rational.multiplyAll([$("3/2"), $("4/3"), $("-1/2")]), $("-1/1"))
    Assert.equals(Rational.sumAll([]), zero)
    Assert.equals(Rational.multiplyAll([]), one)
    Assert.equals(Rational.negate(third), $("-1/3"))
    Assert.equals(Rational.abs($("-1/3")), third)
    Assert.strictEquals(Rational.sign($("-1/3")), -1)
    Assert.strictEquals(Rational.sign(zero), 0)

    Assert.some(Rational.divide(third, Rational.fromBigInt(3n)), $("1/9"))
    Assert.equals(Rational.divideUnsafe($("-2/3"), $("4/9")), $("-3/2"))
    Assert.isNone(Rational.divide(third, zero))
    Assert.strictEquals(Assert.throws(() => Rational.divideUnsafe(third, zero), RangeError).message, "Division by zero")
  })

  it("arithmetic preserves canonical fractions with shared factors, signs and zero", () => {
    assertRational(Rational.sum($("1/6"), $("1/10")), 4n, 15n)
    assertRational(Rational.subtract($("1/6"), $("1/10")), 1n, 15n)
    assertRational(Rational.sum(third, $("-1/3")), 0n, 1n)
    assertRational(Rational.subtract(third, third), 0n, 1n)
    assertRational(Rational.multiply($("6/35"), $("14/15")), 4n, 25n)
    assertRational(Rational.divideUnsafe($("6/35"), $("-15/14")), -4n, 25n)
    assertRational(Rational.multiply(zero, third), 0n, 1n)
    assertRational(Rational.divideUnsafe(zero, $("-2/3")), 0n, 1n)
  })

  it("pow takes integer exponents, inverting for negative ones", () => {
    // Twelve pure fifths overshoot seven octaves by the Pythagorean comma.
    const twelveFifths = Rational.powUnsafe($("3/2"), 12)
    assertRational(twelveFifths, 531441n, 4096n)
    Assert.isTrue(
      Rational.isGreaterThan(twelveFifths, Rational.pow(Rational.fromBigInt(2n), 7).pipe(Option.getOrThrow))
    )

    Assert.some(Rational.pow(third, -1), Rational.fromBigInt(3n))
    Assert.some(Rational.pow($("-2/3"), -3), $("-27/8"))
    Assert.some(Rational.pow(zero, 0), one)
    Assert.isNone(Rational.pow(zero, -1))
    Assert.strictEquals(Assert.throws(() => Rational.powUnsafe(zero, -1), RangeError).message, "Division by zero")
    for (const exponent of [0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      Assert.strictEquals(
        Assert.throws(() => Rational.pow(third, exponent), RangeError).message,
        `Exponent must be a safe integer, got ${exponent}`
      )
    }
  })

  it("nthRoot is exact, and none when the root is not rational", () => {
    Assert.some(Rational.nthRoot($("8/27"), 3), $("2/3"))
    Assert.some(Rational.nthRoot(3)($("-8/27")), $("-2/3"))
    assertRational(Rational.nthRootUnsafe(3)($("-8/27")), -2n, 3n)
    Assert.isNone(Rational.nthRoot($("2"), 2))
    Assert.isNone(Rational.nthRoot($("1/2"), 2))
    Assert.some(Rational.nthRoot(zero, Number.MAX_SAFE_INTEGER), zero)
    Assert.some(Rational.nthRoot(one, Number.MAX_SAFE_INTEGER), one)
    Assert.some(Rational.nthRoot($("-1"), Number.MAX_SAFE_INTEGER), $("-1"))
    Assert.isNone(Rational.nthRoot($("2"), Number.MAX_SAFE_INTEGER))
    Assert.isNone(Rational.nthRoot($("1/2"), Number.MAX_SAFE_INTEGER))
    Assert.strictEquals(
      Assert.throws(() => Rational.nthRootUnsafe($("2"), 2), RangeError).message,
      "Cannot take a rational root of degree 2 of 2/1"
    )
  })

  it("nthRoot and nthRootUnsafe require a positive safe integer degree", () => {
    for (const degree of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      for (const root of [Rational.nthRoot, Rational.nthRootUnsafe]) {
        Assert.strictEquals(
          Assert.throws(() => root(zero, degree), RangeError).message,
          `Degree must be a positive safe integer, got ${degree}`
        )
      }
    }
  })

  it("Order, Equivalence, Equal and Hash compare exact values", () => {
    const nearlyThird = Rational.fromBigDecimal(BigDecimal.fromStringUnsafe("0.333333333333333333333333"))
    Assert.strictEquals(Rational.Order(third, nearlyThird), 1)
    Assert.strictEquals(Rational.Order(nearlyThird, third), -1)
    Assert.strictEquals(Rational.Order($("-1/2"), $("-1/3")), -1)
    Assert.strictEquals(Rational.Order(Rational.makeUnsafe(2n, 6n), third), 0)
    Assert.isTrue(Rational.Equivalence(Rational.makeUnsafe(-2n, -6n), third))
    Assert.isFalse(Rational.Equivalence(third, nearlyThird))

    Assert.isTrue(Equal.equals(Rational.makeUnsafe(2n, 6n), third))
    Assert.isFalse(Equal.equals(third, nearlyThird))
    Assert.isFalse(Equal.equals(third, "1/3"))
    Assert.strictEquals(Hash.hash(Rational.makeUnsafe(2n, 6n)), Hash.hash(third))

    Assert.isTrue(Rational.isLessThan(nearlyThird, third))
    Assert.isTrue(Rational.isLessThanOrEqualTo(third, third))
    Assert.isFalse(Rational.isGreaterThan(third, third))
    Assert.isTrue(Rational.isGreaterThanOrEqualTo(third, nearlyThird))
    Assert.isTrue(Rational.between(third, { minimum: zero, maximum: one }))
    Assert.equals(Rational.clamp($("5/2"), { minimum: zero, maximum: one }), one)
    Assert.equals(Rational.min(third, nearlyThird), nearlyThird)
    Assert.equals(Rational.max(third, nearlyThird), third)
    Assert.isTrue(Rational.isInteger(Rational.makeUnsafe(4n, 2n)))
    Assert.isFalse(Rational.isInteger(third))
    Assert.isTrue(Rational.isZero(Rational.makeUnsafe(0n, 5n)))
    Assert.isTrue(Rational.isNegative($("-1/3")))
    Assert.isTrue(Rational.isPositive(third))
  })

  it("fromBigDecimal is exact for any scale", () => {
    assertRational(Rational.fromBigDecimal(BigDecimal.fromStringUnsafe("0.1")), 1n, 10n)
    assertRational(Rational.fromBigDecimal(BigDecimal.fromStringUnsafe("-12.50")), -25n, 2n)
    assertRational(Rational.fromBigDecimal(BigDecimal.make(15n, -2)), 1500n, 1n)
    assertRational(Rational.fromBigDecimal(BigDecimal.make(0n, 7)), 0n, 1n)
  })

  it("fromNumber encodes the exact IEEE-754 value and rejects non-finite input", () => {
    Assert.some(Rational.fromNumber(0.5), $("1/2"))
    Assert.some(Rational.fromNumber(-0.75), $("-3/4"))
    // 0.1 is not one tenth: the double nearest to it is 3602879701896397 / 2^55.
    Assert.some(Rational.fromNumber(0.1), Rational.makeUnsafe(3602879701896397n, 1n << 55n))
    Assert.some(Rational.fromNumber(1e21), Rational.fromBigInt(10n ** 21n))
    Assert.some(Rational.fromNumber(Number.MIN_VALUE), Rational.makeUnsafe(1n, 1n << 1074n))
    assertRational(Rational.fromNumberUnsafe(-0), 0n, 1n)
    for (const n of [NaN, Infinity, -Infinity]) {
      Assert.isNone(Rational.fromNumber(n))
      Assert.strictEquals(
        Assert.throws(() => Rational.fromNumberUnsafe(n), RangeError).message,
        `Number must be finite, got ${n}`
      )
    }
  })

  it("toNumberUnsafe rounds the ratio rather than its parts", () => {
    Assert.strictEquals(Rational.toNumberUnsafe(third), 1 / 3)
    Assert.strictEquals(Rational.toNumberUnsafe($("-2/3")), -2 / 3)
    Assert.strictEquals(Rational.toNumberUnsafe(zero), 0)
    // Numerator and denominator are each far beyond Number.MAX_VALUE, the ratio is not.
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.makeUnsafe(10n ** 400n + 1n, 3n * 10n ** 400n)), 1 / 3)
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.fromBigInt(10n ** 400n)), Infinity)
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.makeUnsafe(-1n, 10n ** 400n)), -0)
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => {
        return Rational.toNumberUnsafe(Rational.fromNumberUnsafe(n)) === n
      })
    )
  })

  it("toNumberUnsafe rounds subnormal results once, to nearest with ties to even", () => {
    const minValue = Rational.makeUnsafe(1n, 1n << 1074n)
    // Just above half of Number.MIN_VALUE rounds up to it rather than to zero.
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.makeUnsafe(1n, (1n << 1075n) - 1n)), Number.MIN_VALUE)
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.makeUnsafe(-1n, (1n << 1075n) - 1n)), -Number.MIN_VALUE)
    // Exactly half of Number.MIN_VALUE is a tie, and zero is the even neighbour.
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.makeUnsafe(1n, 1n << 1075n)), 0)
    // 1.5 * Number.MIN_VALUE is a tie between one and two units; two is even.
    Assert.strictEquals(Rational.toNumberUnsafe(Rational.makeUnsafe(3n, 1n << 1075n)), 2 * Number.MIN_VALUE)
    // Just below 1.5 * Number.MIN_VALUE rounds down to one unit.
    Assert.strictEquals(
      Rational.toNumberUnsafe(Rational.makeUnsafe(3n * (1n << 60n) - 1n, 1n << 1135n)),
      Number.MIN_VALUE
    )
    Assert.strictEquals(Rational.toNumberUnsafe(minValue), Number.MIN_VALUE)
  })

  it("toBigDecimal rounds at the supplied scale", () => {
    const decimal = BigDecimal.fromStringUnsafe
    Assert.equals(Rational.toBigDecimal(third, { scale: 3 }), decimal("0.333"))
    Assert.equals(Rational.toBigDecimal($("2/3"), { scale: 3 }), decimal("0.667"))
    Assert.equals(Rational.toBigDecimal($("-1/8"), { scale: 2 }), decimal("-0.13"))
    Assert.equals(Rational.toBigDecimal($("-1/8"), { scale: 2, mode: "half-even" }), decimal("-0.12"))
    Assert.equals(Rational.toBigDecimal($("-1/8"), { scale: 2, mode: "ceil" }), decimal("-0.12"))
    Assert.equals(Rational.toBigDecimal($("1/4"), { scale: 2 }), decimal("0.25"))
    Assert.equals(Rational.toBigDecimal(Rational.fromBigInt(1250n), { scale: -2 }), decimal("1300"))
    Assert.equals(third.pipe(Rational.toBigDecimal({ scale: 1 })), decimal("0.3"))
    Assert.strictEquals(
      Assert.throws(() => Rational.toBigDecimal(third, { scale: 0.5 }), RangeError).message,
      "Scale must be a safe integer, got 0.5"
    )
  })

  it("format and fromString are inverses over canonical fraction strings", () => {
    Assert.strictEquals(Rational.format($("6/5")), "6/5")
    Assert.strictEquals(Rational.format(zero), "0/1")
    Assert.strictEquals(Rational.format(Rational.fromBigInt(-3n)), "-3/1")

    Assert.some(Rational.fromString("-4/-6"), $("2/3"))
    Assert.some(Rational.fromString("3"), Rational.fromBigInt(3n))
    Assert.some(Rational.fromString("+1/3"), third)
    for (const s of ["", " 1/2", "1/0", "1.5", "1/", "/2", "1/2/3", "1e3", "a/b"]) {
      Assert.isNone(Rational.fromString(s))
    }
    Assert.strictEquals(
      Assert.throws(() => Rational.fromStringUnsafe("1/0"), Error).message,
      "Invalid rational string: 1/0"
    )

    fc.assert(
      fc.property(fc.bigInt(), fc.bigInt().filter((d) => d !== 0n), (numerator, denominator) => {
        const rational = Rational.makeUnsafe(numerator, denominator)
        return Equal.equals(Rational.fromStringUnsafe(Rational.format(rational)), rational)
      })
    )
  })

  it("toString, toJSON, inspect and pipe", () => {
    Assert.strictEquals(String(third), "Rational(1/3)")
    Assert.equals(third.toJSON(), { _id: "Rational", numerator: "1", denominator: "3" })
    Assert.strictEquals(inspect(third), inspect(third.toJSON()))
    Assert.equals(third.pipe(Rational.multiply(Rational.fromBigInt(3n))), one)
  })
})
