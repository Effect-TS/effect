import { describe, it } from "@effect/vitest"
import { ByteSize, Equal, Hash, Option } from "effect"
import { Assert } from "effect/testing"
import * as fc from "fast-check"

const arb = fc.bigInt({ min: 0n, max: 10n ** 40n }).map(ByteSize.bytes)

describe("ByteSize", () => {
  it("decodes strict inputs and validates numeric values at runtime", () => {
    Assert.equals(ByteSize.fromInputUnsafe("4MB"), ByteSize.megabytes(4))
    Assert.some(ByteSize.fromInput("100kB"), ByteSize.kilobytes(100))
    Assert.some(ByteSize.fromInput("2 mebibytes"), ByteSize.mebibytes(2))
    Assert.some(ByteSize.fromInput("0B"), ByteSize.zero)
    for (const input of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, -1n]) {
      Assert.isNone(ByteSize.fromInput(input))
      Assert.throws(() => ByteSize.fromInputUnsafe(input))
    }
  })

  it("constructs exact decimal and binary units", () => {
    const decimal = [
      ByteSize.kilobytes,
      ByteSize.megabytes,
      ByteSize.gigabytes,
      ByteSize.terabytes,
      ByteSize.petabytes,
      ByteSize.exabytes,
      ByteSize.zettabytes,
      ByteSize.yottabytes,
      ByteSize.ronnabytes,
      ByteSize.quettabytes
    ]
    const binary = [
      ByteSize.kibibytes,
      ByteSize.mebibytes,
      ByteSize.gibibytes,
      ByteSize.tebibytes,
      ByteSize.pebibytes,
      ByteSize.exbibytes,
      ByteSize.zebibytes,
      ByteSize.yobibytes
    ]
    decimal.forEach((constructor, index) => {
      Assert.strictEquals(ByteSize.toBigInt(constructor(1n)), 1_000n ** BigInt(index + 1))
    })
    binary.forEach((constructor, index) => {
      Assert.strictEquals(ByteSize.toBigInt(constructor(1n)), 1_024n ** BigInt(index + 1))
    })
  })

  it("validates primitive and unit constructor inputs", () => {
    Assert.equals(ByteSize.bytes(-0), ByteSize.zero)
    Assert.equals(ByteSize.bytes(0n), ByteSize.zero)
    for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, -Infinity]) {
      Assert.throws(() => ByteSize.bytes(value))
    }
    Assert.throws(() => ByteSize.bytes(-1n))
    Assert.equals(ByteSize.kilobytes(1.5), ByteSize.bytes(1500))
    Assert.equals(ByteSize.megabytes(2.01), ByteSize.bytes(2_010_000))
    Assert.equals(ByteSize.quettabytes(4e-15), ByteSize.bytes(4_000_000_000_000_000))
    Assert.equals(ByteSize.petabytes(8.00000000000001), ByteSize.bytes(8_000_000_000_000_010))
    Assert.equals(ByteSize.kibibytes(0.5), ByteSize.bytes(512))
    Assert.throws(() => ByteSize.kibibytes(0.1))
    Assert.throws(() => ByteSize.kilobytes(1.0005))
    Assert.throws(() => ByteSize.yottabytes(9.718626485371681e-10))
    Assert.throws(() => ByteSize.petabytes(9.007199254740993))
  })

  it("parses strict SI and IEC strings exactly", () => {
    const cases: ReadonlyArray<readonly [string, bigint]> = [
      ["0 B", 0n],
      ["1 byte", 1n],
      ["1500 bytes", 1500n],
      ["1.5 kB", 1500n],
      ["1.5KiB", 1536n],
      ["0.001 kB", 1n],
      ["2 megabytes", 2_000_000n],
      ["2 mebibytes", 2_097_152n],
      ["  9007199254740993 B  ", 9_007_199_254_740_993n]
    ]
    for (const [input, expected] of cases) {
      Assert.equals(ByteSize.fromStringUnsafe(input), ByteSize.bytes(expected))
      Assert.some(ByteSize.fromString(input), ByteSize.bytes(expected))
    }
  })

  it("rejects ambiguous, negative, and fractional-byte strings", () => {
    const invalid = [
      "",
      "1",
      "+1 B",
      "-1 B",
      "1e3 B",
      "1_000 B",
      "0.5 B",
      "0.1 KiB",
      "1 KB",
      "1 mb",
      "1 Mb",
      "1 K",
      "1 b",
      "1 MiB trailing"
    ]
    for (const input of invalid) {
      Assert.isNone(ByteSize.fromString(input))
      Assert.throws(() => ByteSize.fromStringUnsafe(input))
    }
  })

  it("uses a branded bigint representation", () => {
    const value = ByteSize.bytes(9_007_199_254_740_993n)
    Assert.strictEquals(typeof value, "bigint")
    Assert.strictEquals(String(value), "9007199254740993")
    Assert.isTrue(Equal.equals(value, ByteSize.bytes(9_007_199_254_740_993n)))
    Assert.strictEquals(Hash.hash(value), Hash.hash(9_007_199_254_740_993n))
    Assert.isTrue(ByteSize.isByteSize(value))
    Assert.isTrue(ByteSize.isByteSize(0n))
    Assert.isFalse(ByteSize.isByteSize(-1n))
  })

  it("converts to numbers only within the safe-integer range", () => {
    Assert.some(ByteSize.toNumber(ByteSize.bytes(BigInt(Number.MAX_SAFE_INTEGER))), Number.MAX_SAFE_INTEGER)
    Assert.isNone(ByteSize.toNumber(ByteSize.bytes(BigInt(Number.MAX_SAFE_INTEGER) + 1n)))
    Assert.throws(() => ByteSize.toNumberUnsafe(ByteSize.bytes(BigInt(Number.MAX_SAFE_INTEGER) + 1n)))
    Assert.strictEquals(ByteSize.toUnit(ByteSize.kibibytes(3), "KiB"), 3)
  })

  it("supports ordering and checked arithmetic", () => {
    const one = ByteSize.bytes(1)
    const two = ByteSize.bytes(2)
    const three = ByteSize.bytes(3)
    Assert.strictEquals(ByteSize.Order(one, two), -1)
    Assert.strictEquals(ByteSize.Order(two, two), 0)
    Assert.strictEquals(ByteSize.Order(two, one), 1)
    Assert.equals(ByteSize.sum(one, two), three)
    Assert.some(ByteSize.subtract(three, one), two)
    Assert.isNone(ByteSize.subtract(one, two))
    Assert.throws(() => ByteSize.subtractUnsafe(one, two))
    Assert.some(ByteSize.times(three, 2), ByteSize.bytes(6))
    Assert.isNone(ByteSize.times(three, -1))
    Assert.isNone(ByteSize.times(three, 0.5))
    Assert.some(ByteSize.divide(ByteSize.bytes(7), 2), three)
    Assert.isNone(ByteSize.divide(three, 0))
    Assert.isNone(ByteSize.divide(three, 0.5))
    Assert.equals(ByteSize.ReducerSum.combineAll([one, two]), three)
    Assert.equals(ByteSize.ReducerSum.combineAll([]), ByteSize.zero)
    Assert.equals(ByteSize.CombinerMin.combine(one, two), one)
    Assert.equals(ByteSize.CombinerMax.combine(one, two), two)
  })

  it("formats without losing the represented value", () => {
    Assert.strictEquals(ByteSize.format(ByteSize.bytes(0)), "0 B")
    Assert.strictEquals(ByteSize.format(ByteSize.bytes(1536)), "1.5 KiB")
    Assert.strictEquals(ByteSize.format(ByteSize.bytes(1536), { system: "decimal" }), "1.54 kB")
    Assert.strictEquals(
      ByteSize.format(ByteSize.bytes(1500), { unit: "kB", precision: 3, trailingZeros: true }),
      "1.500 kB"
    )
    Assert.strictEquals(ByteSize.format(ByteSize.mebibytes(1)), "1 MiB")
    Assert.strictEquals(ByteSize.format(ByteSize.subtractUnsafe(ByteSize.mebibytes(1), ByteSize.bytes(1))), "1 MiB")
    Assert.strictEquals(ByteSize.format(ByteSize.bytes(10n ** 35n), { system: "decimal" }), "100000 QB")
    Assert.throws(() => ByteSize.format(ByteSize.zero, { precision: 21 }))
  })

  it("roundtrips canonical strings", () => {
    fc.assert(fc.property(arb, (value) => {
      Assert.equals(ByteSize.fromStringUnsafe(`${value} B`), value)
    }))
  })

  it("preserves arithmetic invariants", () => {
    fc.assert(fc.property(arb, arb, (a, b) => {
      if (ByteSize.isGreaterThanOrEqualTo(a, b)) {
        Assert.equals(ByteSize.sum(ByteSize.subtractUnsafe(a, b), b), a)
      } else {
        Assert.isNone(ByteSize.subtract(a, b))
      }
    }))
    fc.assert(fc.property(arb, fc.bigInt({ min: 1n, max: 1_000n }), (value, divisor) => {
      const quotient = Option.getOrThrow(ByteSize.divide(value, divisor))
      const product = Option.getOrThrow(ByteSize.times(quotient, divisor))
      Assert.isTrue(ByteSize.isLessThanOrEqualTo(product, value))
      Assert.isTrue(ByteSize.isLessThan(value, ByteSize.sum(product, ByteSize.bytes(divisor))))
    }))
  })

  it("is total for arbitrary strings", () => {
    fc.assert(fc.property(fc.string(), (input) => {
      ByteSize.fromString(input)
    }))
  })
})
