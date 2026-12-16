import { describe, it } from "@effect/vitest"
import { BigDecimal, Equal, Hash } from "effect"
import { Assert } from "effect/testing"
import * as fc from "fast-check"
import { isDeepStrictEqual } from "node:util"

const $ = BigDecimal.fromStringUnsafe

const assertDivide = (x: string, y: string, z: string) => {
  Assert.some(BigDecimal.divide($(x), $(y)), $(z))
  Assert.equals(BigDecimal.divideUnsafe($(x), $(y)), $(z))
}

describe("BigDecimal", () => {
  it("make", () => {
    Assert.strictEquals(BigDecimal.make(1n, Number.MAX_SAFE_INTEGER).scale, Number.MAX_SAFE_INTEGER)
    Assert.strictEquals(BigDecimal.make(1n, Number.MIN_SAFE_INTEGER).scale, Number.MIN_SAFE_INTEGER)
    for (const scale of [0.5, NaN, Infinity, -Infinity, Number.MAX_VALUE, Number.MIN_SAFE_INTEGER - 1]) {
      Assert.strictEquals(
        Assert.throws(() => BigDecimal.make(1n, scale), RangeError).message,
        `Scale must be a safe integer, got ${scale}`
      )
    }
  })

  it("makeNormalizedUnsafe validates the value and scale", () => {
    Assert.strictEquals(
      Assert.throws(() => BigDecimal.makeNormalizedUnsafe(120n, 0), RangeError).message,
      "Value must be normalized"
    )
    Assert.strictEquals(
      Assert.throws(() => BigDecimal.makeNormalizedUnsafe(-120n, 0), RangeError).message,
      "Value must be normalized"
    )
    Assert.strictEquals(
      Assert.throws(() => BigDecimal.makeNormalizedUnsafe(1n, 0.5), RangeError).message,
      "Scale must be a safe integer, got 0.5"
    )
  })

  it("isBigDecimal", () => {
    Assert.isTrue(BigDecimal.isBigDecimal($("0")))
    Assert.isTrue(BigDecimal.isBigDecimal($("987")))
    Assert.isTrue(BigDecimal.isBigDecimal($("123.0")))
    Assert.isTrue(BigDecimal.isBigDecimal($("0.123")))
    Assert.isTrue(BigDecimal.isBigDecimal($("123.456")))
    Assert.isFalse(BigDecimal.isBigDecimal("1"))
    Assert.isFalse(BigDecimal.isBigDecimal(true))
  })

  it("sign", () => {
    Assert.strictEquals(BigDecimal.sign($("-5")), -1)
    Assert.strictEquals(BigDecimal.sign($("0")), 0)
    Assert.strictEquals(BigDecimal.sign($("5")), 1)
    Assert.strictEquals(BigDecimal.sign($("-123.456")), -1)
    Assert.strictEquals(BigDecimal.sign($("456.789")), 1)
  })

  it("equals", () => {
    Assert.isTrue(BigDecimal.equals($("1"), $("1")))
    Assert.isTrue(BigDecimal.equals($("0.00012300"), $("0.000123")))
    Assert.isTrue(BigDecimal.equals($("5"), $("5.0")))
    Assert.isTrue(BigDecimal.equals($("123.0000"), $("123.00")))
    Assert.isFalse(BigDecimal.equals($("1"), $("2")))
    Assert.isFalse(BigDecimal.equals($("1"), $("1.1")))
    Assert.isFalse(BigDecimal.equals($("1"), $("0.1")))
  })

  it("sum", () => {
    Assert.equals(BigDecimal.sum($("2"), $("0")), $("2"))
    Assert.equals(BigDecimal.sum($("0"), $("2")), $("2"))
    Assert.equals(BigDecimal.sum($("0"), $("0")), $("0"))
    Assert.equals(BigDecimal.sum($("2"), $("1")), $("3"))
    Assert.equals(BigDecimal.sum($("3.00000"), $("50")), $("53"))
    Assert.equals(BigDecimal.sum($("1.23"), $("0.0045678")), $("1.2345678"))
    Assert.equals(BigDecimal.sum($("123.456"), $("-123.456")), $("0"))
  })

  it("sumAll", () => {
    Assert.equals(BigDecimal.sumAll([]), $("0"))
    Assert.equals(BigDecimal.sumAll([$("2"), $("3"), $("4")]), $("9"))
    Assert.equals(BigDecimal.sumAll([$("1.5"), $("-1.5")]), $("0"))
  })

  it("multiply", () => {
    Assert.equals(BigDecimal.multiply($("3"), $("2")), $("6"))
    Assert.equals(BigDecimal.multiply($("3"), $("0")), $("0"))
    Assert.equals(BigDecimal.multiply($("3"), $("-1")), $("-3"))
    Assert.equals(BigDecimal.multiply($("3"), $("0.5")), $("1.5"))
    Assert.equals(BigDecimal.multiply($("3"), $("-2.5")), $("-7.5"))
  })

  it("multiplyAll", () => {
    Assert.equals(BigDecimal.multiplyAll([]), $("1"))
    Assert.equals(BigDecimal.multiplyAll([$("2"), $("3"), $("4")]), $("24"))
    Assert.equals(BigDecimal.multiplyAll([$("2"), $("0"), $("4")]), $("0"))
  })

  it("subtract", () => {
    Assert.equals(BigDecimal.subtract($("0"), $("1")), $("-1"))
    Assert.equals(BigDecimal.subtract($("2.1"), $("1")), $("1.1"))
    Assert.equals(BigDecimal.subtract($("3"), $("1")), $("2"))
    Assert.equals(BigDecimal.subtract($("3"), $("0")), $("3"))
    Assert.equals(BigDecimal.subtract($("3"), $("-1")), $("4"))
    Assert.equals(BigDecimal.subtract($("3"), $("0.5")), $("2.5"))
    Assert.equals(BigDecimal.subtract($("3"), $("-2.5")), $("5.5"))
  })

  it("roundTerminal", () => {
    Assert.strictEquals(BigDecimal.roundTerminal(0n), 0n)
    Assert.strictEquals(BigDecimal.roundTerminal(4n), 0n)
    Assert.strictEquals(BigDecimal.roundTerminal(5n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(9n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(49n), 0n)
    Assert.strictEquals(BigDecimal.roundTerminal(59n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(99n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(-4n), 0n)
    Assert.strictEquals(BigDecimal.roundTerminal(-5n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(-9n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(-49n), 0n)
    Assert.strictEquals(BigDecimal.roundTerminal(-59n), 1n)
    Assert.strictEquals(BigDecimal.roundTerminal(-99n), 1n)
  })

  it("divide", () => {
    assertDivide("0", "1", "0")
    assertDivide("0", "10", "0")
    assertDivide("2", "1", "2")
    assertDivide("20", "1", "20")
    assertDivide("10", "10", "1")
    assertDivide("100", "10.0", "10")
    assertDivide("20.0", "200", "0.1")
    assertDivide("4", "2", "2.0")
    assertDivide("15", "3", "5.0")
    assertDivide("1", "2", "0.5")
    assertDivide("1", "0.02", "50")
    assertDivide("1", "0.2", "5")
    assertDivide("1.0", "0.02", "50")
    assertDivide("1", "0.020", "50")
    assertDivide("5.0", "4.00", "1.25")
    assertDivide("5.0", "4.000", "1.25")
    assertDivide("5", "4.000", "1.25")
    assertDivide("5", "4", "1.25")
    assertDivide("100", "5", "20")
    assertDivide("-50", "5", "-10")
    assertDivide("200", "-5", "-40.0")
    assertDivide(
      "1",
      "3",
      "0.3333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333"
    )
    assertDivide(
      "-2",
      "-3",
      "0.6666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666667"
    )
    assertDivide(
      "-12.34",
      "1.233",
      "-10.00811030008110300081103000811030008110300081103000811030008110300081103000811030008110300081103001"
    )
    assertDivide(
      "125348",
      "352.2283",
      "355.8714617763535752237966114591019517738921035021887792661748076460636467881768727839301952739175132"
    )

    Assert.isNone(BigDecimal.divide($("5"), $("0")))
    Assert.strictEquals(
      Assert.throws(() => BigDecimal.divideUnsafe($("5"), $("0")), RangeError).message,
      "Division by zero"
    )
  })

  it("Equivalence", () => {
    Assert.isTrue(BigDecimal.Equivalence($("1"), $("1")))
    Assert.isTrue(BigDecimal.Equivalence($("0.00012300"), $("0.000123")))
    Assert.isTrue(BigDecimal.Equivalence($("5"), $("5.00")))
    Assert.isFalse(BigDecimal.Equivalence($("1"), $("2")))
    Assert.isFalse(BigDecimal.Equivalence($("1"), $("1.1")))
  })

  it("Order", () => {
    Assert.strictEquals(BigDecimal.Order($("1"), $("2")), -1)
    Assert.strictEquals(BigDecimal.Order($("2"), $("1")), 1)
    Assert.strictEquals(BigDecimal.Order($("2"), $("2")), 0)
    Assert.strictEquals(BigDecimal.Order($("1"), $("1.1")), -1)
    Assert.strictEquals(BigDecimal.Order($("1.1"), $("1")), 1)
    Assert.strictEquals(BigDecimal.Order($("0.00012300"), $("0.000123")), 0)
    Assert.strictEquals(BigDecimal.Order($("5"), $("5.000")), 0)
    Assert.strictEquals(BigDecimal.Order($("5"), $("0.500")), 1)
    Assert.strictEquals(BigDecimal.Order($("5"), $("50.00")), -1)
  })

  it("Order and Equivalence support extreme scale differences", () => {
    const positive = BigDecimal.make(1n, 0)
    const negative = BigDecimal.make(-1n, 0)
    const positiveTiny = BigDecimal.make(1n, Number.MAX_SAFE_INTEGER)
    const negativeTiny = BigDecimal.make(-1n, Number.MAX_SAFE_INTEGER)
    const zeroTiny = BigDecimal.make(0n, Number.MAX_SAFE_INTEGER)

    Assert.strictEquals(BigDecimal.Order(positive, positiveTiny), 1)
    Assert.strictEquals(BigDecimal.Order(positiveTiny, positive), -1)
    Assert.strictEquals(BigDecimal.Order(negative, negativeTiny), -1)
    Assert.strictEquals(BigDecimal.Order(negativeTiny, negative), 1)
    Assert.strictEquals(BigDecimal.Order(BigDecimal.make(0n, 0), zeroTiny), 0)
    Assert.isFalse(BigDecimal.Equivalence(positive, positiveTiny))
    Assert.isTrue(BigDecimal.Equivalence(BigDecimal.make(0n, 0), zeroTiny))

    const equal = Object.freeze(BigDecimal.make(10n ** 101n, 101))
    Assert.strictEquals(BigDecimal.Order(Object.freeze(BigDecimal.make(1n, 0)), equal), 0)
    Assert.isTrue(BigDecimal.Equivalence(Object.freeze(BigDecimal.make(1n, 0)), equal))

    const scale = Number.MAX_SAFE_INTEGER
    const below = BigDecimal.make(9n, -scale)
    const above = BigDecimal.make(10n ** 102n, -(scale - 101))
    Assert.strictEquals(BigDecimal.Order(below, above), -1)
    Assert.strictEquals(BigDecimal.Order(above, below), 1)
    Assert.isFalse(BigDecimal.Equivalence(below, above))

    const power = 10n ** 102n
    for (const sign of [-1n, 1n]) {
      const exact = BigDecimal.make(sign, -1)
      const next = BigDecimal.make(sign * (power + 1n), 101)
      Assert.strictEquals(BigDecimal.Order(exact, next), sign === 1n ? -1 : 1)
      Assert.strictEquals(BigDecimal.Order(next, exact), sign === 1n ? 1 : -1)
      Assert.isFalse(BigDecimal.Equivalence(exact, next))
    }
  })

  it("Order and Equivalence agree with exact bounded scale alignment", () => {
    const values = [-12345n, -100n, -1n, 0n, 1n, 100n, 12345n]
    const scales = [-102, -101, -100, -8, -1, 0, 1, 8, 100, 101, 102]
    const decimals = values.flatMap((value) => scales.map((scale) => BigDecimal.make(value, scale)))

    for (const self of decimals) {
      for (const that of decimals) {
        const scale = Math.max(self.scale, that.scale)
        const selfValue = BigDecimal.scale(self, scale).value
        const thatValue = BigDecimal.scale(that, scale).value
        const expected = selfValue < thatValue ? -1 : selfValue > thatValue ? 1 : 0
        Assert.strictEquals(BigDecimal.Order(self, that), expected)
        Assert.strictEquals(BigDecimal.Equivalence(self, that), expected === 0)
      }
    }
  })

  it("isLessThan", () => {
    Assert.isTrue(BigDecimal.isLessThan($("2"), $("3")))
    Assert.isFalse(BigDecimal.isLessThan($("3"), $("3")))
    Assert.isFalse(BigDecimal.isLessThan($("4"), $("3")))
  })

  it("isLessThanOrEqualTo", () => {
    Assert.isTrue(BigDecimal.isLessThanOrEqualTo($("2"), $("3")))
    Assert.isTrue(BigDecimal.isLessThanOrEqualTo($("3"), $("3")))
    Assert.isFalse(BigDecimal.isLessThanOrEqualTo($("4"), $("3")))
  })

  it("isGreaterThan", () => {
    Assert.isFalse(BigDecimal.isGreaterThan($("2"), $("3")))
    Assert.isFalse(BigDecimal.isGreaterThan($("3"), $("3")))
    Assert.isTrue(BigDecimal.isGreaterThan($("4"), $("3")))
  })

  it("isGreaterThanOrEqualTo", () => {
    Assert.isFalse(BigDecimal.isGreaterThanOrEqualTo($("2"), $("3")))
    Assert.isTrue(BigDecimal.isGreaterThanOrEqualTo($("3"), $("3")))
    Assert.isTrue(BigDecimal.isGreaterThanOrEqualTo($("4"), $("3")))
  })

  it("between", () => {
    Assert.isTrue(BigDecimal.between({ minimum: $("0"), maximum: $("5") })($("3")))
    Assert.isFalse(BigDecimal.between({ minimum: $("0"), maximum: $("5") })($("-1")))
    Assert.isFalse(BigDecimal.between({ minimum: $("0"), maximum: $("5") })($("6")))
    Assert.isFalse(BigDecimal.between({ minimum: $("0.02"), maximum: $("5") })($("0.0123")))
    Assert.isTrue(BigDecimal.between({ minimum: $("0.02"), maximum: $("5") })($("0.05")))

    Assert.isTrue(BigDecimal.between($("3"), { minimum: $("0"), maximum: $("5") }))
  })

  it("clamp", () => {
    Assert.equals(BigDecimal.clamp({ minimum: $("0"), maximum: $("5") })($("3")), $("3"))
    Assert.equals(BigDecimal.clamp({ minimum: $("0"), maximum: $("5") })($("-1")), $("0"))
    Assert.equals(BigDecimal.clamp({ minimum: $("0"), maximum: $("5") })($("6")), $("5"))
    Assert.equals(BigDecimal.clamp({ minimum: $("0.02"), maximum: $("5") })($("0.0123")), $("0.02"))

    Assert.equals(BigDecimal.clamp($("3"), { minimum: $("0"), maximum: $("5") }), $("3"))
  })

  it("min", () => {
    Assert.equals(BigDecimal.min($("2"), $("3")), $("2"))
    Assert.equals(BigDecimal.min($("5"), $("0.1")), $("0.1"))
    Assert.equals(BigDecimal.min($("0.005"), $("3")), $("0.005"))
    Assert.equals(BigDecimal.min($("123.456"), $("1.2")), $("1.2"))
  })

  it("max", () => {
    Assert.equals(BigDecimal.max($("2"), $("3")), $("3"))
    Assert.equals(BigDecimal.max($("5"), $("0.1")), $("5"))
    Assert.equals(BigDecimal.max($("0.005"), $("3")), $("3"))
    Assert.equals(BigDecimal.max($("123.456"), $("1.2")), $("123.456"))
  })

  it("abs", () => {
    Assert.equals(BigDecimal.abs($("2")), $("2"))
    Assert.equals(BigDecimal.abs($("-3")), $("3"))
    Assert.equals(BigDecimal.abs($("0.000456")), $("0.000456"))
    Assert.equals(BigDecimal.abs($("-0.123")), $("0.123"))
  })

  it("negate", () => {
    Assert.equals(BigDecimal.negate($("2")), $("-2"))
    Assert.equals(BigDecimal.negate($("-3")), $("3"))
    Assert.equals(BigDecimal.negate($("0.000456")), $("-0.000456"))
    Assert.equals(BigDecimal.negate($("-0.123")), $("0.123"))
  })

  it("remainder", () => {
    Assert.some(BigDecimal.remainder($("5"), $("2")), $("1"))
    Assert.some(BigDecimal.remainder($("4"), $("2")), $("0"))
    Assert.some(BigDecimal.remainder($("123.456"), $("0.2")), $("0.056"))
    Assert.isNone(BigDecimal.remainder($("5"), $("0")))
  })

  it("unsafeRemainder", () => {
    Assert.equals(BigDecimal.remainderUnsafe($("5"), $("2")), $("1"))
    Assert.equals(BigDecimal.remainderUnsafe($("4"), $("2")), $("0"))
    Assert.equals(BigDecimal.remainderUnsafe($("123.456"), $("0.2")), $("0.056"))
    Assert.strictEquals(
      Assert.throws(() => BigDecimal.remainderUnsafe($("5"), $("0")), RangeError).message,
      "Division by zero"
    )
  })

  it("normalize", () => {
    Assert.equals(BigDecimal.normalize($("0")), BigDecimal.makeNormalizedUnsafe(0n, 0), {
      equivalence: isDeepStrictEqual
    })
    Assert.equals(BigDecimal.normalize($("0.123000")), BigDecimal.makeNormalizedUnsafe(123n, 3), {
      equivalence: isDeepStrictEqual
    })
    Assert.equals(BigDecimal.normalize($("123.000")), BigDecimal.makeNormalizedUnsafe(123n, 0), {
      equivalence: isDeepStrictEqual
    })
    Assert.equals(BigDecimal.normalize($("-0.000123000")), BigDecimal.makeNormalizedUnsafe(-123n, 6), {
      equivalence: isDeepStrictEqual
    })
    Assert.equals(BigDecimal.normalize($("-123.000")), BigDecimal.makeNormalizedUnsafe(-123n, 0), {
      equivalence: isDeepStrictEqual
    })
    Assert.equals(BigDecimal.normalize($("12300000")), BigDecimal.makeNormalizedUnsafe(123n, -5), {
      equivalence: isDeepStrictEqual
    })
  })

  it("normalize caches results without changing the original's enumerable properties", () => {
    for (
      const [value, scale, expectedValue, expectedScale] of [
        [0n, Number.MAX_SAFE_INTEGER, 0n, 0],
        [0n, Number.MIN_SAFE_INTEGER, 0n, 0],
        [123n, 2, 123n, 2],
        [-123000n, 2, -123n, -1],
        [10n ** 4097n, 4097, 1n, 0],
        [100n, Number.MIN_SAFE_INTEGER + 2, 1n, Number.MIN_SAFE_INTEGER]
      ] as const
    ) {
      const decimal = BigDecimal.make(value, scale)
      const normalized = BigDecimal.normalize(decimal)
      Assert.strictEquals(normalized.value, expectedValue)
      Assert.strictEquals(normalized.scale, expectedScale)
      Assert.strictEquals(BigDecimal.normalize(decimal), normalized)
      Assert.strictEquals(BigDecimal.normalize(normalized), normalized)
      Assert.strictEquals(decimal.value, value)
      Assert.strictEquals(decimal.scale, scale)
      Assert.equals(Object.keys(decimal), ["value", "scale"])
      Assert.equals(Object.keys(normalized), ["value", "scale"])
    }
  })

  it("normalize returns the same cached result through a proxy", () => {
    const wrappers = new WeakMap<object, object>()
    const handler: ProxyHandler<object> = {
      get(target, key) {
        const value = Reflect.get(target, key)
        if (typeof value !== "object" || value === null) return value
        let wrapper = wrappers.get(value)
        if (wrapper === undefined) wrappers.set(value, wrapper = new Proxy(value, handler))
        return wrapper
      }
    }
    const decimal = new Proxy($("12.50"), handler) as BigDecimal.BigDecimal
    Assert.strictEquals(BigDecimal.normalize(decimal), BigDecimal.normalize(decimal))
  })

  it("normalize rejects an unsafe resulting scale", () => {
    const decimal = BigDecimal.make(10n, Number.MIN_SAFE_INTEGER)
    const message = `Scale must be a safe integer, got ${Number.MIN_SAFE_INTEGER - 1}`
    Assert.strictEquals(Assert.throws(() => BigDecimal.normalize(decimal), RangeError).message, message)
    Assert.strictEquals(Assert.throws(() => BigDecimal.normalize(decimal), RangeError).message, message)
  })

  it("fromString", () => {
    Assert.some(BigDecimal.fromString("2"), BigDecimal.make(2n, 0))
    Assert.some(BigDecimal.fromString("-2"), BigDecimal.make(-2n, 0))
    Assert.some(BigDecimal.fromString("0.123"), BigDecimal.make(123n, 3))
    Assert.some(BigDecimal.fromString("200"), BigDecimal.make(200n, 0))
    Assert.some(BigDecimal.fromString("20000000"), BigDecimal.make(20000000n, 0))
    Assert.some(BigDecimal.fromString("-20000000"), BigDecimal.make(-20000000n, 0))
    Assert.some(BigDecimal.fromString("2.00"), BigDecimal.make(200n, 2))
    Assert.some(BigDecimal.fromString("0.0000200"), BigDecimal.make(200n, 7))
    Assert.some(BigDecimal.fromString(""), BigDecimal.normalize(BigDecimal.make(0n, 0)))
    Assert.some(BigDecimal.fromString("1e5"), BigDecimal.make(1n, -5))
    Assert.some(BigDecimal.fromString("1E15"), BigDecimal.make(1n, -15))
    Assert.some(BigDecimal.fromString("1e+5"), BigDecimal.make(1n, -5))
    Assert.some(BigDecimal.fromString("1E+15"), BigDecimal.make(1n, -15))
    Assert.some(BigDecimal.fromString("-1.5E3"), BigDecimal.make(-15n, -2))
    Assert.some(BigDecimal.fromString("-1.5e3"), BigDecimal.make(-15n, -2))
    Assert.some(BigDecimal.fromString("-.5e3"), BigDecimal.make(-5n, -2))
    Assert.some(BigDecimal.fromString("-5e3"), BigDecimal.make(-5n, -3))
    Assert.some(BigDecimal.fromString("-5e-3"), BigDecimal.make(-5n, 3))
    Assert.some(BigDecimal.fromString("15e-3"), BigDecimal.make(15n, 3))
    Assert.some(BigDecimal.fromString("0.00002e5"), BigDecimal.make(2n, 0))
    Assert.some(BigDecimal.fromString("0.00002e-5"), BigDecimal.make(2n, 10))
    Assert.isNone(BigDecimal.fromString("0.0000e2e1"))
    Assert.isNone(BigDecimal.fromString("0.1.2"))
    Assert.isNone(BigDecimal.fromString(".-1"))
    Assert.isNone(BigDecimal.fromString(".+1"))
  })

  it("fromString rejects scales beyond 10_000", () => {
    Assert.some(BigDecimal.fromString("1e10000"), BigDecimal.make(1n, -10_000))
    Assert.some(BigDecimal.fromString("1e-10000"), BigDecimal.make(1n, 10_000))
    Assert.isNone(BigDecimal.fromString("1e10001"))
    Assert.isNone(BigDecimal.fromString("1e-10001"))
    Assert.isNone(BigDecimal.fromString("0.1e-10000"))
    Assert.isNone(BigDecimal.fromString(`1.${"0".repeat(10_001)}`))
    Assert.isNone(BigDecimal.fromString("10e10000"))
    Assert.isNone(BigDecimal.fromString("1e300000000"))
  })

  it("arithmetic rejects scale alignment beyond 20_000", () => {
    const large = BigDecimal.make(1n, -20_001)
    const small = BigDecimal.make(1n, 20_001)

    Assert.throws(() => BigDecimal.sum(large, $("1")), RangeError)
    Assert.throws(() => BigDecimal.subtract($("1"), large), RangeError)
    Assert.throws(() => BigDecimal.remainder(large, $("1")), RangeError)
    Assert.throws(() => BigDecimal.scale(large, 0), RangeError)
    Assert.throws(() => BigDecimal.truncate(small), RangeError)
    Assert.throws(() => BigDecimal.round(small), RangeError)

    Assert.equals(
      BigDecimal.sum($("1e10000"), $("1e-10000")),
      $(`1${"0".repeat(10_000)}.${"0".repeat(9_999)}1`)
    )
    Assert.equals(BigDecimal.truncate(BigDecimal.make(1n, 20_000)), $("0"))

    // no alignment needed
    const huge = BigDecimal.make(1n, -300_000_000)
    Assert.equals(BigDecimal.sum(huge, $("0")), huge)
    Assert.equals(BigDecimal.scale(huge, huge.scale), huge)
    Assert.equals(BigDecimal.truncate(huge), huge)
    Assert.equals(BigDecimal.floor(huge), huge)
    Assert.equals(BigDecimal.ceil(huge), huge)
    Assert.equals(BigDecimal.round(huge), huge)
    Assert.equals(BigDecimal.round($("1e10000"), { mode: "half-even" }), $("1e10000"))
  })

  it("format", () => {
    Assert.strictEquals(BigDecimal.format($("0")), "0")
    Assert.strictEquals(BigDecimal.format($("2")), "2")
    Assert.strictEquals(BigDecimal.format($("-2")), "-2")
    Assert.strictEquals(BigDecimal.format($("0.123")), "0.123")
    Assert.strictEquals(BigDecimal.format($("200")), "200")
    Assert.strictEquals(BigDecimal.format($("20000000")), "20000000")
    Assert.strictEquals(BigDecimal.format($("-20000000")), "-20000000")
    Assert.strictEquals(BigDecimal.format($("2.00")), "2")
    Assert.strictEquals(BigDecimal.format($("0.200")), "0.2")
    Assert.strictEquals(BigDecimal.format($("0.123000")), "0.123")
    Assert.strictEquals(BigDecimal.format($("-456.123")), "-456.123")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(10n, -1)), "100")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(1n, -25)), "1e+25")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(12345n, -25)), "1.2345e+29")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(12345n, 25)), "1.2345e-21")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(-12345n, 20)), "-1.2345e-16")
  })

  it("format preserves the boundary between plain and scientific notation", () => {
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(1n, 15)), "0.000000000000001")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(-1n, 16)), "-1e-16")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(-1n, -15)), "-1000000000000000")
    Assert.strictEquals(BigDecimal.format(BigDecimal.make(1n, -16)), "1e+16")
  })

  it("toExponential", () => {
    Assert.strictEquals(BigDecimal.toExponential(BigDecimal.make(0n, 42)), "0e+0")
    Assert.strictEquals(BigDecimal.toExponential($("-1")), "-1e+0")
    Assert.strictEquals(BigDecimal.toExponential($("123.4500")), "1.2345e+2")
    Assert.strictEquals(BigDecimal.toExponential($("-0.0012345")), "-1.2345e-3")
  })

  it("toJSON()", () => {
    Assert.equals(JSON.stringify($("2")), JSON.stringify({ _id: "BigDecimal", value: "2", scale: 0 }))
  })

  it("inspect", () => {
    if (typeof window === "undefined") {
      // oxlint-disable-next-line @typescript-eslint/no-require-imports
      const { inspect } = require("node:util")
      Assert.equals(inspect($("2")), inspect({ _id: "BigDecimal", value: "2", scale: 0 }))
    }
  })

  it("toString()", () => {
    Assert.strictEquals(String($("2")), "BigDecimal(2)")
  })

  it("Equal.symbol", () => {
    Assert.isTrue(Equal.equals($("2"), $("2")))
    Assert.isTrue(Equal.equals($("2"), $("2.00")))
    Assert.isFalse(Equal.equals($("2"), $("2.01")))
    Assert.isFalse(Equal.equals($("2"), 2))
  })

  it("Hash.symbol preserves hashes across equivalent representations", () => {
    for (
      const [value, scale, normalizedValue, normalizedScale] of [
        [0n, 42, 0n, 0],
        [12345n, 0, 12345n, 0],
        [12345000n, 7, 12345n, 4],
        [-12345000n, 7, -12345n, 4]
      ] as const
    ) {
      const decimal = BigDecimal.make(value, scale)
      const normalized = BigDecimal.make(normalizedValue, normalizedScale)
      Assert.strictEquals(Hash.hash(decimal), Hash.combine(Hash.hash(normalizedValue), Hash.number(normalizedScale)))
      Assert.strictEquals(Hash.hash(decimal), Hash.hash(normalized))
    }
  })

  it("pipe()", () => {
    Assert.equals($("2").pipe(BigDecimal.multiply($("3"))), $("6"), { equivalence: isDeepStrictEqual })
  })

  it("scale", () => {
    Assert.equals(BigDecimal.scale($("3.0005"), 3), $("3.000"), { equivalence: isDeepStrictEqual })
  })

  it("fromBigInt", () => {
    Assert.equals(BigDecimal.fromBigInt(1n), BigDecimal.make(1n, 0), { equivalence: isDeepStrictEqual })
  })

  it("fromNumber", () => {
    Assert.some(BigDecimal.fromNumber(123), BigDecimal.make(123n, 0))
    Assert.some(BigDecimal.fromNumber(123.456), BigDecimal.make(123456n, 3))
    Assert.isNone(BigDecimal.fromNumber(Infinity))
  })

  it("toNumberUnsafe", () => {
    Assert.strictEquals(BigDecimal.toNumberUnsafe($("123.456")), 123.456)
  })

  it("isInteger", () => {
    Assert.isTrue(BigDecimal.isInteger($("0")))
    Assert.isTrue(BigDecimal.isInteger($("1")))
    Assert.isFalse(BigDecimal.isInteger($("1.1")))
  })

  it("isZero", () => {
    Assert.isTrue(BigDecimal.isZero($("0")))
    Assert.isFalse(BigDecimal.isZero($("1")))
  })

  it("isNegative", () => {
    Assert.isTrue(BigDecimal.isNegative($("-1")))
    Assert.isFalse(BigDecimal.isNegative($("0")))
    Assert.isFalse(BigDecimal.isNegative($("1")))
  })

  it("isPositive", () => {
    Assert.isFalse(BigDecimal.isPositive($("-1")))
    Assert.isFalse(BigDecimal.isPositive($("0")))
    Assert.isTrue(BigDecimal.isPositive($("1")))
  })

  it("digitAt", () => {
    Assert.equals(BigDecimal.digitAt($("12.34"), -2), 0n)
    Assert.equals(BigDecimal.digitAt($("12.34"), -1), 1n)
    Assert.equals(BigDecimal.digitAt($("12.34"), 0), 2n)
    Assert.equals(BigDecimal.digitAt($("12.34"), 1), 3n)
    Assert.equals(BigDecimal.digitAt($("12.34"), 2), 4n)
    Assert.equals(BigDecimal.digitAt($("12.34"), 3), 0n)
  })

  it("round: ceil", () => {
    Assert.equals(BigDecimal.ceil($("145"), -1), $("150"))
    Assert.equals(BigDecimal.ceil(-1)($("145")), $("150"))
    Assert.equals(BigDecimal.ceil($("-14.5")), $("-14"))

    Assert.equals(BigDecimal.round($("321.123"), { mode: "ceil", scale: -3 }), $("1000"))
    Assert.equals(BigDecimal.round($("145"), { mode: "ceil", scale: -1 }), $("150"))
    Assert.equals(BigDecimal.round($("-2.0"), { mode: "ceil", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-1.9"), { mode: "ceil", scale: 0 }), $("-1"))
    Assert.equals(BigDecimal.round($("0.12345678987654321"), { mode: "ceil", scale: 13 }), $("0.1234567898766"))
    Assert.equals(BigDecimal.round($("-0.12345678987654321"), { mode: "ceil", scale: 13 }), $("-0.1234567898765"))
  })

  it("round: floor", () => {
    Assert.equals(BigDecimal.floor($("145"), -1), $("140"))
    Assert.equals(BigDecimal.floor(-1)($("145")), $("140"))
    Assert.equals(BigDecimal.floor($("-14.5")), $("-15"))

    Assert.equals(BigDecimal.round($("321.123"), { mode: "floor", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "floor", scale: -1 }), $("140"))
    Assert.equals(BigDecimal.round($("-2.1"), { mode: "floor", scale: 0 }), $("-3"))
    Assert.equals(BigDecimal.round($("-1.9"), { mode: "floor", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("0.12345678987654321"), { mode: "floor", scale: 13 }), $("0.1234567898765"))
    Assert.equals(BigDecimal.round($("-0.12345678987654321"), { mode: "floor", scale: 13 }), $("-0.1234567898766"))
  })

  it("round: to-zero (truncate)", () => {
    Assert.equals(BigDecimal.truncate($("145"), -1), $("140"))
    Assert.equals(BigDecimal.truncate(-1)($("145")), $("140"))
    Assert.equals(BigDecimal.truncate($("-14.5")), $("-14"))

    Assert.equals(BigDecimal.round($("321.123"), { mode: "to-zero", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "to-zero", scale: -1 }), $("140"))
    Assert.equals(BigDecimal.round($("-2.1"), { mode: "to-zero", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-1.9"), { mode: "to-zero", scale: 0 }), $("-1"))
    Assert.equals(BigDecimal.round($("0.12345678987654321"), { mode: "to-zero", scale: 13 }), $("0.1234567898765"))
    Assert.equals(BigDecimal.round($("-0.12345678987654321"), { mode: "to-zero", scale: 13 }), $("-0.1234567898765"))
  })

  it("round: from-zero", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "from-zero", scale: -3 }), $("1000"))
    Assert.equals(BigDecimal.round($("145"), { mode: "from-zero", scale: -1 }), $("150"))
    Assert.equals(BigDecimal.round($("-2.1"), { mode: "from-zero", scale: 0 }), $("-3"))
    Assert.equals(BigDecimal.round($("-1.9"), { mode: "from-zero", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("0.12345678987654321"), { mode: "from-zero", scale: 13 }), $("0.1234567898766"))
    Assert.equals(BigDecimal.round($("-0.12345678987654321"), { mode: "from-zero", scale: 13 }), $("-0.1234567898766"))
  })

  it("round: half-ceil", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "half-ceil", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "half-ceil", scale: -1 }), $("150"))
    Assert.equals(BigDecimal.round($("-2.5"), { mode: "half-ceil", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("1.95"), { mode: "half-ceil", scale: 1 }), $("2"))
    Assert.equals(BigDecimal.round($("-1.95"), { mode: "half-ceil", scale: 1 }), $("-1.9"))
    Assert.equals(BigDecimal.round($("0.1234567898765"), { mode: "half-ceil", scale: 12 }), $("0.123456789877"))
    Assert.equals(BigDecimal.round($("-0.1234567898765"), { mode: "half-ceil", scale: 12 }), $("-0.123456789876"))
  })

  it("round: half-floor", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "half-floor", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "half-floor", scale: -1 }), $("140"))
    Assert.equals(BigDecimal.round($("-2.4"), { mode: "half-floor", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-2.5"), { mode: "half-floor", scale: 0 }), $("-3"))
    Assert.equals(BigDecimal.round($("1.95"), { mode: "half-floor", scale: 1 }), $("1.9"))
    Assert.equals(BigDecimal.round($("-1.95"), { mode: "half-floor", scale: 1 }), $("-2"))
    Assert.equals(BigDecimal.round($("0.1234567898765"), { mode: "half-floor", scale: 12 }), $("0.123456789876"))
    Assert.equals(BigDecimal.round($("-0.1234567898765"), { mode: "half-floor", scale: 12 }), $("-0.123456789877"))
  })

  it("round: half-to-zero", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "half-to-zero", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "half-to-zero", scale: -1 }), $("140"))
    Assert.equals(BigDecimal.round($("-2.4"), { mode: "half-to-zero", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-2.5"), { mode: "half-to-zero", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("1.95"), { mode: "half-to-zero", scale: 1 }), $("1.9"))
    Assert.equals(BigDecimal.round($("-1.95"), { mode: "half-to-zero", scale: 1 }), $("-1.9"))
    Assert.equals(BigDecimal.round($("0.1234567898765"), { mode: "half-to-zero", scale: 12 }), $("0.123456789876"))
    Assert.equals(BigDecimal.round($("-0.1234567898765"), { mode: "half-to-zero", scale: 12 }), $("-0.123456789876"))
  })

  it("round: half-from-zero", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "half-from-zero", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "half-from-zero", scale: -1 }), $("150"))
    Assert.equals(BigDecimal.round($("-2.4"), { mode: "half-from-zero", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-2.5"), { mode: "half-from-zero", scale: 0 }), $("-3"))
    Assert.equals(BigDecimal.round($("1.95"), { mode: "half-from-zero", scale: 1 }), $("2"))
    Assert.equals(BigDecimal.round($("-1.95"), { mode: "half-from-zero", scale: 1 }), $("-2"))
    Assert.equals(BigDecimal.round($("0.1234567898765"), { mode: "half-from-zero", scale: 12 }), $("0.123456789877"))
    Assert.equals(BigDecimal.round($("-0.1234567898765"), { mode: "half-from-zero", scale: 12 }), $("-0.123456789877"))
  })

  it("round: half-even", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "half-even", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "half-even", scale: -1 }), $("140"))
    Assert.equals(BigDecimal.round($("-2.4"), { mode: "half-even", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-2.5"), { mode: "half-even", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("1.95"), { mode: "half-even", scale: 1 }), $("2"))
    Assert.equals(BigDecimal.round($("-1.95"), { mode: "half-even", scale: 1 }), $("-2"))
    Assert.equals(BigDecimal.round($("0.1234567898765"), { mode: "half-even", scale: 12 }), $("0.123456789876"))
    Assert.equals(BigDecimal.round($("-0.1234567898765"), { mode: "half-even", scale: 12 }), $("-0.123456789876"))
  })

  it("round: half-odd", () => {
    Assert.equals(BigDecimal.round($("321.123"), { mode: "half-odd", scale: -3 }), $("0"))
    Assert.equals(BigDecimal.round($("145"), { mode: "half-odd", scale: -1 }), $("150"))
    Assert.equals(BigDecimal.round($("-2.4"), { mode: "half-odd", scale: 0 }), $("-2"))
    Assert.equals(BigDecimal.round($("-2.5"), { mode: "half-odd", scale: 0 }), $("-3"))
    Assert.equals(BigDecimal.round($("1.95"), { mode: "half-odd", scale: 1 }), $("1.9"))
    Assert.equals(BigDecimal.round($("-1.95"), { mode: "half-odd", scale: 1 }), $("-1.9"))
    Assert.equals(BigDecimal.round($("0.1234567898765"), { mode: "half-odd", scale: 12 }), $("0.123456789877"))
    Assert.equals(BigDecimal.round($("-0.1234567898765"), { mode: "half-odd", scale: 12 }), $("-0.123456789877"))
  })
})

// This test is skipped because it is slow. It remains here as an opt-in test for
// debugging or active development of features in the `BigDecimal` module.
describe.skip("Property based testing", () => {
  const zeroArb = fc.constant(BigDecimal.makeNormalizedUnsafe(0n, 0))
  const bigDecimalArb = fc.tuple(fc.bigInt(), fc.integer()).map(([value, scale]) => BigDecimal.make(value, scale))
  const arbWithZero = fc.oneof({ arbitrary: zeroArb, weight: 1 }, { arbitrary: bigDecimalArb, weight: 3 })

  it("unsafeFromString and format should be inverses", () => {
    fc.assert(fc.property(arbWithZero, (bd) => {
      return BigDecimal.equals(BigDecimal.fromStringUnsafe(BigDecimal.format(bd)), bd)
    }))
  })

  it("toExponential should harmonize with Number.prototype.toExponential", () => {
    const actualNumbers = fc.float().filter((n) => Number.isFinite(n))
    fc.assert(fc.property(actualNumbers, (n) => {
      return n.toExponential() === BigDecimal.toExponential(BigDecimal.fromNumberUnsafe(n))
    }))
  })
})
