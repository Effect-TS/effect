import { pipe } from "effect/Function"
import * as N from "effect/Number"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

const iterableThatFailsAfterZero = (): Iterable<number> => ({
  [Symbol.iterator]: function*() {
    yield 2
    yield 0
    throw new Error("iteration continued past zero")
  }
})

describe("Number", () => {
  it("re-exports the global Number constructor", () => {
    Assert.strictEquals(N.Number, globalThis.Number)
  })

  it("coerces values with Number semantics", () => {
    Assert.strictEquals(N.Number("42"), 42)
    Assert.strictEquals(N.Number("3.14"), 3.14)
    Assert.strictEquals(N.Number(true), 1)
    Assert.strictEquals(N.Number(null), 0)
  })
})

describe("isNumber", () => {
  it("returns true for numbers, including NaN and infinities", () => {
    Assert.isTrue(N.isNumber(0))
    Assert.isTrue(N.isNumber(-1.5))
    Assert.isTrue(N.isNumber(NaN))
    Assert.isTrue(N.isNumber(Infinity))
  })

  it("returns false for non-number values", () => {
    Assert.isFalse(N.isNumber("1"))
    Assert.isFalse(N.isNumber(new globalThis.Number(1)))
    Assert.isFalse(N.isNumber(null))
    Assert.isFalse(N.isNumber(undefined))
  })
})

describe("sum", () => {
  it("adds numbers in data-first and data-last forms", () => {
    Assert.strictEquals(N.sum(2, 3), 5)
    Assert.strictEquals(pipe(2, N.sum(3)), 5)
  })

  it("preserves zero and supports negative operands", () => {
    Assert.strictEquals(N.sum(0, 5), 5)
    Assert.strictEquals(N.sum(-2, 5), 3)
  })
})

describe("multiply", () => {
  it("multiplies numbers in data-first and data-last forms", () => {
    Assert.strictEquals(N.multiply(2, 3), 6)
    Assert.strictEquals(pipe(2, N.multiply(3)), 6)
  })

  it("handles zero and negative operands", () => {
    Assert.strictEquals(N.multiply(0, 5), 0)
    Assert.strictEquals(N.multiply(-2, 5), -10)
  })
})

describe("subtract", () => {
  it("subtracts numbers in data-first and data-last forms", () => {
    Assert.strictEquals(N.subtract(5, 3), 2)
    Assert.strictEquals(pipe(5, N.subtract(3)), 2)
  })

  it("supports negative results", () => {
    Assert.strictEquals(N.subtract(2, 5), -3)
    Assert.strictEquals(N.subtract(-2, -5), 3)
  })
})

describe("divide", () => {
  it("divides numbers in data-first and data-last forms", () => {
    Assert.some(N.divide(6, 3), 2)
    Assert.some(pipe(6, N.divide(3)), 2)
    Assert.some(N.divide(0, 3), 0)
  })

  it("returns none for zero and negative-zero divisors", () => {
    Assert.isNone(N.divide(6, 0))
    Assert.isNone(N.divide(6, -0))
  })
})

describe("increment", () => {
  it("adds one to the input", () => {
    Assert.strictEquals(N.increment(2), 3)
    Assert.strictEquals(N.increment(-1), 0)
  })
})

describe("decrement", () => {
  it("subtracts one from the input", () => {
    Assert.strictEquals(N.decrement(3), 2)
    Assert.strictEquals(N.decrement(0), -1)
  })
})

describe("Order", () => {
  it("compares less than, equal, and greater than values", () => {
    Assert.strictEquals(N.Order(1, 2), -1)
    Assert.strictEquals(N.Order(2, 2), 0)
    Assert.strictEquals(N.Order(3, 2), 1)
  })

  it("treats NaN as less than any non-NaN and equal to NaN", () => {
    Assert.strictEquals(N.Order(NaN, 1), -1)
    Assert.strictEquals(N.Order(1, NaN), 1)
    Assert.strictEquals(N.Order(NaN, NaN), 0)
  })

  it("treats 0 and -0 as equal", () => {
    Assert.strictEquals(N.Order(0, -0), 0)
    Assert.strictEquals(N.Order(-0, 0), 0)
  })
})

describe("Equivalence", () => {
  it("returns true for equal numbers and false for different numbers", () => {
    Assert.isTrue(N.Equivalence(1, 1))
    Assert.isFalse(N.Equivalence(1, 2))
  })

  it("treats NaN as equivalent to NaN and 0 as equivalent to -0", () => {
    Assert.isTrue(N.Equivalence(NaN, NaN))
    Assert.isTrue(N.Equivalence(0, -0))
  })
})

describe("isLessThan", () => {
  it("returns true only when the first operand is strictly smaller", () => {
    Assert.isTrue(N.isLessThan(2, 3))
    Assert.isFalse(N.isLessThan(3, 3))
    Assert.isFalse(N.isLessThan(4, 3))
  })

  it("supports the data-last form", () => {
    Assert.isTrue(pipe(2, N.isLessThan(3)))
  })
})

describe("isLessThanOrEqualTo", () => {
  it("returns true for smaller or equal values", () => {
    Assert.isTrue(N.isLessThanOrEqualTo(2, 3))
    Assert.isTrue(N.isLessThanOrEqualTo(3, 3))
    Assert.isFalse(N.isLessThanOrEqualTo(4, 3))
  })

  it("supports the data-last form", () => {
    Assert.isTrue(pipe(2, N.isLessThanOrEqualTo(3)))
  })
})

describe("isGreaterThan", () => {
  it("returns true only when the first operand is strictly greater", () => {
    Assert.isFalse(N.isGreaterThan(2, 3))
    Assert.isFalse(N.isGreaterThan(3, 3))
    Assert.isTrue(N.isGreaterThan(4, 3))
  })

  it("supports the data-last form", () => {
    Assert.isTrue(pipe(4, N.isGreaterThan(3)))
  })
})

describe("isGreaterThanOrEqualTo", () => {
  it("returns true for greater or equal values", () => {
    Assert.isFalse(N.isGreaterThanOrEqualTo(2, 3))
    Assert.isTrue(N.isGreaterThanOrEqualTo(3, 3))
    Assert.isTrue(N.isGreaterThanOrEqualTo(4, 3))
  })

  it("supports the data-last form", () => {
    Assert.isTrue(pipe(4, N.isGreaterThanOrEqualTo(3)))
  })
})

describe("between", () => {
  it("includes both bounds and excludes values outside the range", () => {
    const options = { minimum: 0, maximum: 5 }

    Assert.isTrue(N.between(0, options))
    Assert.isTrue(N.between(3, options))
    Assert.isTrue(N.between(5, options))
    Assert.isFalse(N.between(-1, options))
    Assert.isFalse(N.between(6, options))
  })

  it("supports the data-last form", () => {
    Assert.isTrue(pipe(3, N.between({ minimum: 0, maximum: 5 })))
  })
})

describe("clamp", () => {
  it("returns the input when it is within bounds and clamps out-of-range values", () => {
    const options = { minimum: 1, maximum: 5 }

    Assert.strictEquals(N.clamp(3, options), 3)
    Assert.strictEquals(N.clamp(0, options), 1)
    Assert.strictEquals(N.clamp(6, options), 5)
  })

  it("supports the data-last form", () => {
    Assert.strictEquals(pipe(3, N.clamp({ minimum: 1, maximum: 5 })), 3)
  })

  it("clamps NaN to the minimum according to Number.Order", () => {
    Assert.strictEquals(N.clamp(Number.NaN, { minimum: 1, maximum: 5 }), 1)
  })
})

describe("min", () => {
  it("returns the smaller value in data-first and data-last forms", () => {
    Assert.strictEquals(N.min(2, 3), 2)
    Assert.strictEquals(pipe(2, N.min(3)), 2)
    Assert.strictEquals(N.min(5, 0.1), 0.1)
  })

  it("returns the first argument when both values compare as equal", () => {
    Assert.strictEquals(N.min(-0, 0), -0)
    Assert.isTrue(Object.is(N.min(0, -0), 0))
  })
})

describe("max", () => {
  it("returns the larger value in data-first and data-last forms", () => {
    Assert.strictEquals(N.max(2, 3), 3)
    Assert.strictEquals(pipe(2, N.max(3)), 3)
    Assert.strictEquals(N.max(0.005, 3), 3)
  })

  it("returns the first argument when both values compare as equal", () => {
    Assert.isTrue(Object.is(N.max(-0, 0), -0))
    Assert.isTrue(Object.is(N.max(0, -0), 0))
  })
})

describe("sign", () => {
  it("returns -1, 0, or 1 for negative, zero, and positive numbers", () => {
    Assert.strictEquals(N.sign(-5), -1)
    Assert.strictEquals(N.sign(0), 0)
    Assert.strictEquals(N.sign(-0), 0)
    Assert.strictEquals(N.sign(5), 1)
  })

  it("treats NaN as less than zero because it delegates to Number.Order", () => {
    Assert.strictEquals(N.sign(NaN), -1)
  })
})

describe("sumAll", () => {
  it("sums arrays and arbitrary iterables", () => {
    Assert.strictEquals(N.sumAll([2, 3, 4]), 9)
    Assert.strictEquals(N.sumAll(new Set([1, 2, 3])), 6)
  })

  it("returns zero for an empty iterable", () => {
    Assert.strictEquals(N.sumAll([]), 0)
  })
})

describe("multiplyAll", () => {
  it("multiplies arrays and returns one for an empty iterable", () => {
    Assert.strictEquals(N.multiplyAll([2, 3, 4]), 24)
    Assert.strictEquals(N.multiplyAll([]), 1)
  })

  it("stops iterating once it encounters zero", () => {
    Assert.strictEquals(N.multiplyAll(iterableThatFailsAfterZero()), 0)
  })
})

describe("remainder", () => {
  it("computes integer and decimal remainders in data-first and data-last forms", () => {
    Assert.strictEquals(N.remainder(3, 2), 1)
    Assert.strictEquals(N.remainder(0.3, 0.2), 0.1)
    Assert.strictEquals(pipe(0.3, N.remainder(0.2)), 0.1)
  })

  it("preserves the dividend sign, including negative zero", () => {
    Assert.strictEquals(N.remainder(-5, 2), -1)
    Assert.strictEquals(N.remainder(-4, 2), -0)
    Assert.strictEquals(N.remainder(-0, 2), -0)
  })

  it("preserves the dividend sign with negative divisors", () => {
    Assert.strictEquals(N.remainder(5, -2), 1)
    Assert.strictEquals(N.remainder(-5, -2), -1)
    Assert.strictEquals(N.remainder(-4, -2), -0)
  })

  it("returns NaN when the divisor is zero", () => {
    Assert.isNaN(N.remainder(5, 0))
    Assert.isNaN(N.remainder(Number("1e-101"), 0))
  })

  it("returns NaN for non-finite operands", () => {
    Assert.isNaN(N.remainder(NaN, 1))
    Assert.isNaN(N.remainder(Infinity, 1))
    Assert.isNaN(N.remainder(-Infinity, 1))
    Assert.isNaN(N.remainder(1, Infinity))
    Assert.isNaN(N.remainder(1, -Infinity))
  })

  it("handles small floats / scientific notation", () => {
    const divisor = 1e-7

    // Valid multiples (integer * 1e-7)
    Assert.strictEquals(N.remainder(0, divisor), 0)
    Assert.strictEquals(N.remainder(1e-7, divisor), 0)
    Assert.strictEquals(N.remainder(2e-7, divisor), 0)
    Assert.strictEquals(N.remainder(3e-7, divisor), 0)

    // Invalid — 2.5 and 1.5 are not integers
    Assert.strictEquals(N.remainder(2.5e-7, divisor), 5e-8)
    Assert.strictEquals(N.remainder(1.5e-7, divisor), 5e-8)
  })

  it("preserves signs in scientific notation", () => {
    const divisor = 1e-7

    Assert.strictEquals(N.remainder(-2.5e-7, divisor), -5e-8)
    Assert.strictEquals(N.remainder(2.5e-7, -divisor), 5e-8)
    Assert.strictEquals(N.remainder(-2.5e-7, -divisor), -5e-8)
    Assert.strictEquals(N.remainder(-0, divisor), -0)
  })

  it("handles scientific notation beyond the toFixed precision limit", () => {
    const divisor = Number("1e-101")

    Assert.strictEquals(N.remainder(0, divisor), 0)
    Assert.strictEquals(N.remainder(divisor, divisor), 0)
    Assert.strictEquals(N.remainder(Number("3e-101"), divisor), 0)
    Assert.strictEquals(N.remainder(Number("2.5e-101"), divisor), Number("5e-102"))
    Assert.strictEquals(N.remainder(Number("-3e-101"), divisor), -0)
  })

  it("handles subnormal values", () => {
    const min = Number.MIN_VALUE

    Assert.strictEquals(N.remainder(min, min), 0)
    Assert.strictEquals(N.remainder(min * 2, min), 0)
    Assert.strictEquals(N.remainder(min, min * 2), min)
  })

  it("preserves nonzero subnormal remainders", () => {
    const divisor = Number("1e-323")

    Assert.strictEquals(N.remainder(Number("1.042e-321"), divisor), Number.MIN_VALUE)
    Assert.strictEquals(N.remainder(Number("-1.042e-321"), divisor), -Number.MIN_VALUE)
  })

  it("handles large values formatted in scientific notation", () => {
    const large = Number("1e21")

    Assert.strictEquals(N.remainder(large, 2), 0)
    Assert.strictEquals(N.remainder(large, 3), 1)
    Assert.strictEquals(N.remainder(3, large), 3)
    Assert.strictEquals(N.remainder(-large, 2), -0)
  })

  it("handles decimal coefficients beyond the safe integer range", () => {
    Assert.strictEquals(N.remainder(100000000000000.05, 0.03), 0)
    Assert.strictEquals(N.remainder(100000000000000.1, 0.03), 0.02)
  })

  it("preserves exact integer remainders beyond the safe integer range", () => {
    const large = 2 ** 60

    Assert.strictEquals(N.remainder(large, 5), 1)
    Assert.strictEquals(N.remainder(-large, 5), -1)
    Assert.strictEquals(N.remainder(large, -5), 1)
    Assert.strictEquals(N.remainder(large + 256, large), 256)
    Assert.strictEquals(N.remainder(-large, 2), -0)
  })

  it("preserves exact integer dividends with fractional divisors", () => {
    const large = 2 ** 60

    Assert.strictEquals(N.remainder(large, 2.5), 1)
    Assert.strictEquals(N.remainder(large, 1.25), 1)
    Assert.strictEquals(N.remainder(large, 3.5), 1)
    Assert.strictEquals(N.remainder(-large, 2.5), -1)
    Assert.strictEquals(N.remainder(large, -2.5), 1)
    Assert.strictEquals(N.remainder(-large, 0.5), -0)
  })

  it("preserves exact integers formatted in scientific notation", () => {
    const large = 2 ** 70

    Assert.strictEquals(N.remainder(large, 3), 1)
    Assert.strictEquals(N.remainder(large, 2.5), 1.5)
  })
})

describe("nextPow2", () => {
  it("rounds non-powers of two up to the next power of two", () => {
    Assert.strictEquals(N.nextPow2(5), 8)
    Assert.strictEquals(N.nextPow2(17), 32)
    Assert.strictEquals(N.nextPow2(2 ** 52 + 1), 2 ** 53)
  })

  it("returns the same value for powers of two and a minimum of two otherwise", () => {
    Assert.strictEquals(N.nextPow2(8), 8)
    Assert.strictEquals(N.nextPow2(2 ** 29), 2 ** 29)
    Assert.strictEquals(N.nextPow2(2 ** 1023), 2 ** 1023)
    Assert.strictEquals(N.nextPow2(1), 2)
    Assert.strictEquals(N.nextPow2(0), 2)
    Assert.strictEquals(N.nextPow2(1.5), 2)
  })

  it("returns NaN for negative inputs", () => {
    Assert.isNaN(N.nextPow2(-1))
  })
})

describe("parse", () => {
  it("parses valid numeric strings using Number semantics", () => {
    Assert.some(N.parse("42"), 42)
    Assert.some(N.parse("3.14"), 3.14)
    Assert.some(N.parse(" 42 "), 42)
  })

  it("supports NaN and infinities as explicit string literals", () => {
    Assert.some(N.parse("NaN"), NaN)
    Assert.some(N.parse("Infinity"), Infinity)
    Assert.some(N.parse("-Infinity"), -Infinity)
  })

  it("returns none for empty or invalid strings", () => {
    Assert.isNone(N.parse(""))
    Assert.isNone(N.parse("   "))
    Assert.isNone(N.parse("not a number"))
  })
})

describe("round", () => {
  it("rounds with positive precision in data-first and data-last forms", () => {
    Assert.strictEquals(N.round(1.1234, 2), 1.12)
    Assert.strictEquals(N.round(1.567, 2), 1.57)
    Assert.strictEquals(pipe(1.567, N.round(2)), 1.57)
  })

  it("supports zero and negative precision", () => {
    Assert.strictEquals(N.round(1.5, 0), 2)
    Assert.strictEquals(N.round(145, -1), 150)
  })

  it("follows Math.round semantics for negative halves", () => {
    Assert.strictEquals(N.round(-1.25, 1), -1.2)
  })

  it("returns integers unchanged at positive precision", () => {
    Assert.strictEquals(N.round(9007199254740990, 2), 9007199254740990)
    Assert.strictEquals(N.round(1e308, 2), 1e308)
  })
})

describe("ReducerSum", () => {
  it("combines values and uses zero as the identity", () => {
    Assert.strictEquals(N.ReducerSum.combine(1, 2), 3)
    Assert.strictEquals(N.ReducerSum.combine(N.ReducerSum.initialValue, 2), 2)
    Assert.strictEquals(N.ReducerSum.combine(2, N.ReducerSum.initialValue), 2)
  })

  it("reduces iterables with combineAll", () => {
    Assert.strictEquals(N.ReducerSum.combineAll([1, 2, 3]), 6)
    Assert.strictEquals(N.ReducerSum.combineAll([]), 0)
  })
})

describe("ReducerMultiply", () => {
  it("combines values and uses one as the identity", () => {
    Assert.strictEquals(N.ReducerMultiply.combine(2, 3), 6)
    Assert.strictEquals(N.ReducerMultiply.combine(N.ReducerMultiply.initialValue, 2), 2)
    Assert.strictEquals(N.ReducerMultiply.combine(2, N.ReducerMultiply.initialValue), 2)
  })

  it("reduces iterables and short-circuits on zero", () => {
    Assert.strictEquals(N.ReducerMultiply.combineAll([2, 3, 4]), 24)
    Assert.strictEquals(N.ReducerMultiply.combineAll([]), 1)
    Assert.strictEquals(N.ReducerMultiply.combineAll(iterableThatFailsAfterZero()), 0)
  })
})

describe("ReducerMax", () => {
  it("combines values and uses negative infinity as the identity", () => {
    Assert.strictEquals(N.ReducerMax.combine(1, 2), 2)
    Assert.strictEquals(N.ReducerMax.combine(N.ReducerMax.initialValue, 2), 2)
    Assert.strictEquals(N.ReducerMax.combine(2, N.ReducerMax.initialValue), 2)
  })

  it("reduces iterables with combineAll", () => {
    Assert.strictEquals(N.ReducerMax.combineAll([1, 5, 3]), 5)
    Assert.strictEquals(N.ReducerMax.combineAll([]), -Infinity)
  })
})

describe("ReducerMin", () => {
  it("combines values and uses infinity as the identity", () => {
    Assert.strictEquals(N.ReducerMin.combine(1, 2), 1)
    Assert.strictEquals(N.ReducerMin.combine(N.ReducerMin.initialValue, 2), 2)
    Assert.strictEquals(N.ReducerMin.combine(2, N.ReducerMin.initialValue), 2)
  })

  it("reduces iterables with combineAll", () => {
    Assert.strictEquals(N.ReducerMin.combineAll([1, 5, 3]), 1)
    Assert.strictEquals(N.ReducerMin.combineAll([]), Infinity)
  })
})
