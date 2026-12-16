import { describe, it } from "@effect/vitest"
import * as BigInt from "effect/BigInt"
import { Assert } from "effect/testing"

describe("BigInt", () => {
  it("Equivalence compares bigints", () => {
    Assert.isTrue(BigInt.Equivalence(1n, 1n))
    Assert.isFalse(BigInt.Equivalence(1n, 2n))
  })

  it("divide returns none for zero divisors and some otherwise", () => {
    Assert.some(BigInt.divide(6n, 3n), 2n)
    Assert.isNone(BigInt.divide(6n, 0n))
    Assert.strictEquals(BigInt.divideUnsafe(6n, 3n), 2n)
  })

  it("sqrt returns integer square roots", () => {
    Assert.some(BigInt.sqrt(4n), 2n)
    Assert.isNone(BigInt.sqrt(-1n))
  })

  it("nthRoot returns integer n-th roots rounded toward zero", () => {
    Assert.some(BigInt.nthRoot(26n, 3), 2n)
    Assert.some(BigInt.nthRoot(3)(27n), 3n)
    Assert.some(BigInt.nthRoot(28n, 3), 3n)
    Assert.some(BigInt.nthRoot(-26n, 3), -2n)
    Assert.some(BigInt.nthRoot(0n, 4), 0n)
    Assert.some(BigInt.nthRoot(-7n, 1), -7n)
    Assert.some(BigInt.nthRoot(2n ** 100n, 2 ** 40), 1n)
    Assert.some(BigInt.nthRoot(2n ** 262144n, 8192), 2n ** 32n)
    Assert.isNone(BigInt.nthRoot(-16n, 4))
  })

  it("nthRoot and nthRootUnsafe require a positive safe integer degree", () => {
    for (const degree of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      for (const root of [BigInt.nthRoot, BigInt.nthRootUnsafe]) {
        const error = Assert.throws(() => root(0n, degree), RangeError)
        Assert.strictEquals(error.message, `Degree must be a positive safe integer, got ${degree}`)
      }
    }
  })

  it("toNumber converts bigints in the safe integer range", () => {
    Assert.some(BigInt.toNumber(42n), 42)
    Assert.isNone(BigInt.toNumber(BigInt.BigInt(Number.MAX_SAFE_INTEGER) + 1n))
  })

  it("fromString parses integers and rejects invalid input", () => {
    Assert.some(BigInt.fromString("42"), 42n)
    Assert.isNone(BigInt.fromString(" "))
    Assert.isNone(BigInt.fromString("a"))
  })

  it("fromNumber converts safe integers to bigint", () => {
    Assert.some(BigInt.fromNumber(42), 42n)
    Assert.isNone(BigInt.fromNumber(Number.MAX_SAFE_INTEGER + 1))
  })

  it("ReducerSum combines values with zero as the identity", () => {
    Assert.strictEquals(BigInt.ReducerSum.combine(1n, 2n), 3n)
    Assert.strictEquals(BigInt.ReducerSum.combine(BigInt.ReducerSum.initialValue, 2n), 2n)
    Assert.strictEquals(BigInt.ReducerSum.combine(2n, BigInt.ReducerSum.initialValue), 2n)
  })

  it("ReducerMultiply combines values with one as the identity", () => {
    Assert.strictEquals(BigInt.ReducerMultiply.combine(2n, 3n), 6n)
    Assert.strictEquals(BigInt.ReducerMultiply.combine(BigInt.ReducerMultiply.initialValue, 2n), 2n)
    Assert.strictEquals(BigInt.ReducerMultiply.combine(2n, BigInt.ReducerMultiply.initialValue), 2n)
  })

  it("CombinerMax returns the larger bigint", () => {
    Assert.strictEquals(BigInt.CombinerMax.combine(1n, 2n), 2n)
  })

  it("CombinerMin returns the smaller bigint", () => {
    Assert.strictEquals(BigInt.CombinerMin.combine(1n, 2n), 1n)
  })

  it("returns a non-negative greatest common divisor", () => {
    Assert.strictEquals(BigInt.gcd(-6n, 4n), 2n)
  })

  it("returns a non-negative least common multiple", () => {
    Assert.strictEquals(BigInt.lcm(6n, -4n), 12n)
  })

  it("returns zero for two zero operands", () => {
    Assert.strictEquals(BigInt.lcm(0n, 0n), 0n)
  })

  it("Order compares bigints", () => {
    Assert.strictEquals(BigInt.Order(1n, 2n), -1)
    Assert.strictEquals(BigInt.Order(2n, 1n), 1)
    Assert.strictEquals(BigInt.Order(1n, 1n), 0)
  })

  it("isLessThan and isLessThanOrEqualTo compare against an upper bound", () => {
    Assert.isTrue(BigInt.isLessThan(2n, 3n))
    Assert.isFalse(BigInt.isLessThan(3n, 3n))
    Assert.isTrue(BigInt.isLessThanOrEqualTo(3n, 3n))
    Assert.isFalse(BigInt.isLessThanOrEqualTo(4n, 3n))
  })

  it("isGreaterThan and isGreaterThanOrEqualTo compare against a lower bound", () => {
    Assert.isTrue(BigInt.isGreaterThan(4n, 3n))
    Assert.isFalse(BigInt.isGreaterThan(3n, 3n))
    Assert.isTrue(BigInt.isGreaterThanOrEqualTo(3n, 3n))
    Assert.isFalse(BigInt.isGreaterThanOrEqualTo(2n, 3n))
  })

  it("between checks inclusive range membership", () => {
    Assert.isTrue(BigInt.between(3n, { minimum: 1n, maximum: 5n }))
    Assert.isFalse(BigInt.between(0n, { minimum: 1n, maximum: 5n }))
    Assert.isFalse(BigInt.between(6n, { minimum: 1n, maximum: 5n }))
  })

  it("clamp restricts a bigint to an inclusive range", () => {
    Assert.strictEquals(BigInt.clamp(3n, { minimum: 1n, maximum: 5n }), 3n)
    Assert.strictEquals(BigInt.clamp(0n, { minimum: 1n, maximum: 5n }), 1n)
    Assert.strictEquals(BigInt.clamp(6n, { minimum: 1n, maximum: 5n }), 5n)
  })

  it("min and max select the smaller and larger bigint", () => {
    Assert.strictEquals(BigInt.min(2n, 3n), 2n)
    Assert.strictEquals(BigInt.max(2n, 3n), 3n)
  })

  it("sign returns the ordering of a bigint against zero", () => {
    Assert.strictEquals(BigInt.sign(5n), 1)
    Assert.strictEquals(BigInt.sign(-5n), -1)
    Assert.strictEquals(BigInt.sign(0n), 0)
  })

  it("isBigInt refines bigints", () => {
    Assert.isTrue(BigInt.isBigInt(1n))
    Assert.isFalse(BigInt.isBigInt(1))
  })

  it("sum, subtract and multiply combine two bigints", () => {
    Assert.strictEquals(BigInt.sum(2n, 3n), 5n)
    Assert.strictEquals(BigInt.subtract(2n, 3n), -1n)
    Assert.strictEquals(BigInt.multiply(2n, 3n), 6n)
  })

  it("increment and decrement step by one", () => {
    Assert.strictEquals(BigInt.increment(2n), 3n)
    Assert.strictEquals(BigInt.decrement(2n), 1n)
  })

  it("abs returns the absolute value", () => {
    Assert.strictEquals(BigInt.abs(-5n), 5n)
    Assert.strictEquals(BigInt.abs(5n), 5n)
  })

  it("remainder keeps the sign of the dividend", () => {
    Assert.strictEquals(BigInt.remainder(-10n, 3n), -1n)
  })

  it("sumAll and multiplyAll fold an iterable", () => {
    Assert.strictEquals(BigInt.sumAll([2n, 3n, 4n]), 9n)
    Assert.strictEquals(BigInt.multiplyAll([2n, 3n, 4n]), 24n)
    Assert.strictEquals(BigInt.multiplyAll([]), 1n)
  })

  it("sqrtUnsafe returns integer square roots and throws for negatives", () => {
    Assert.strictEquals(BigInt.sqrtUnsafe(17n), 4n)
    Assert.strictEquals(BigInt.sqrtUnsafe(2n ** 65536n), 2n ** 32768n)
    Assert.strictEquals(BigInt.sqrtUnsafe(2n ** 65536n - 1n), 2n ** 32768n - 1n)
    const error = Assert.throws(() => BigInt.sqrtUnsafe(-1n), RangeError)
    Assert.strictEquals(error.message, "Cannot take the square root of a negative number")
  })

  it("nthRootUnsafe returns integer n-th roots and throws when there is none", () => {
    Assert.strictEquals(BigInt.nthRootUnsafe(10)(1023n), 1n)
    const error = Assert.throws(() => BigInt.nthRootUnsafe(-16n, 4), RangeError)
    Assert.strictEquals(error.message, "Cannot take an integer root of degree 4 of -16")
  })
})
