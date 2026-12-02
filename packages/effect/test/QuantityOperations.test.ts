import { describe, it } from "@effect/vitest"
import { assertFalse, assertNone, assertTrue, deepStrictEqual, strictEqual, throws } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Equal, Option, Quantity, Result } from "effect"
import * as fc from "fast-check"

const EUR = Dimension.make("EUR")
const euro = Quantity.makeUnit(EUR)
const finance = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, seat: {}, "1": { "%": -2 } })
const q = (input: string) => Quantity.decodeUnsafe(input, finance)
const euros = (amount: string, scale = 0) =>
  Quantity.make(BigDecimal.fromStringUnsafe(amount), Quantity.makeUnit(EUR, Option.getOrThrow(Quantity.toScale(scale))))
const isQuantityError = (error: unknown): undefined => {
  assertTrue(Quantity.isQuantityError(error))
}

// ---------------------------------------------------------------------------
// An independent reference on exact rationals `n / d` (d > 0), in bigint
// ---------------------------------------------------------------------------

interface Rational {
  readonly n: bigint
  readonly d: bigint
}

const pow10 = (k: number) => 10n ** BigInt(k)

const ofDecimal = (x: BigDecimal.BigDecimal): Rational =>
  x.scale >= 0 ? { n: x.value, d: pow10(x.scale) } : { n: x.value * pow10(-x.scale), d: 1n }

// The value of a quantity in the base unit of its dimension
const value = (x: Quantity.Quantity): Rational => {
  const a = x.amount
  return ofDecimal(BigDecimal.make(a.value, a.scale - x.unit.scale))
}

const mul = (x: Rational, y: Rational): Rational => ({ n: x.n * y.n, d: x.d * y.d })
const div = (x: Rational, y: Rational): Rational =>
  y.n < 0n ? { n: -x.n * y.d, d: x.d * -y.n } : { n: x.n * y.d, d: x.d * y.n }
const sub = (x: Rational, y: Rational): Rational => ({ n: x.n * y.d - y.n * x.d, d: x.d * y.d })
const add = (x: Rational, y: Rational): Rational => ({ n: x.n * y.d + y.n * x.d, d: x.d * y.d })
// Whether x is a whole multiple of y (y > 0)
const isMultipleOf = (x: Rational, y: Rational): boolean => (x.n * y.d) % (x.d * y.n) === 0n
const cmp = (x: Rational, y: Rational): number => {
  const l = x.n * y.d
  const r = y.n * x.d
  return l < r ? -1 : l > r ? 1 : 0
}
const abs = (x: Rational): Rational => ({ n: x.n < 0n ? -x.n : x.n, d: x.d })
const ofInt = (n: bigint): Rational => ({ n, d: 1n })
const sameValue = (x: Quantity.Quantity, r: Rational) => cmp(value(x), r) === 0

// `n / d` rounded to an integer, starting from the floor (the implementation truncates)
const roundRational = ({ d, n }: Rational, mode: BigDecimal.RoundingMode): bigint => {
  let floor = n / d
  if (n % d !== 0n && n < 0n) floor -= 1n
  const ceil = n % d === 0n ? floor : floor + 1n
  if (floor === ceil) return floor
  const towardZero = n >= 0n ? floor : ceil
  const awayFromZero = n >= 0n ? ceil : floor
  const twice = 2n * (n - floor * d)
  switch (mode) {
    case "ceil":
      return ceil
    case "floor":
      return floor
    case "to-zero":
      return towardZero
    case "from-zero":
      return awayFromZero
  }
  if (twice < d) return floor
  if (twice > d) return ceil
  switch (mode) {
    case "half-ceil":
      return ceil
    case "half-floor":
      return floor
    case "half-to-zero":
      return towardZero
    case "half-from-zero":
      return awayFromZero
    case "half-even":
      return floor % 2n === 0n ? floor : ceil
    case "half-odd":
      return floor % 2n !== 0n ? floor : ceil
  }
}

const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

// Whether a rational has a finite decimal expansion
const terminates = ({ d, n }: Rational): boolean => {
  let r = d / gcd(n, d)
  while (r % 2n === 0n) r /= 2n
  while (r % 5n === 0n) r /= 5n
  return r === 1n
}

// ---------------------------------------------------------------------------
// Generators: digits across the safe-integer boundary, various exponents and units
// ---------------------------------------------------------------------------

const modes: ReadonlyArray<BigDecimal.RoundingMode> = [
  "ceil",
  "floor",
  "to-zero",
  "from-zero",
  "half-ceil",
  "half-floor",
  "half-to-zero",
  "half-from-zero",
  "half-even",
  "half-odd"
]
const mode = fc.constantFrom(...modes)
const digits = fc.oneof(
  fc.bigInt({ min: -1000n, max: 1000n }),
  fc.bigInt({ min: -(2n ** 70n), max: 2n ** 70n }),
  fc.constantFrom(0n, 1n, -1n, 5n, -5n, 15n, -15n, 2n ** 53n - 1n, 2n ** 53n, -(2n ** 53n), 10n ** 16n)
)
const quantity = fc
  .record({ digits, decimals: fc.integer({ min: -3, max: 6 }), scale: fc.integer({ min: -3, max: 3 }) })
  .map(({ decimals, digits, scale }) =>
    Quantity.make(BigDecimal.make(digits, decimals), Quantity.makeUnit(EUR, Option.getOrThrow(Quantity.toScale(scale))))
  )
const positive = fc
  .record({
    digits: fc.oneof(fc.bigInt({ min: 1n, max: 1000n }), fc.bigInt({ min: 1n, max: 2n ** 60n })),
    decimals: fc.integer({ min: -2, max: 4 }),
    scale: fc.integer({ min: -3, max: 3 })
  })
  .map(({ decimals, digits, scale }) =>
    Quantity.make(BigDecimal.make(digits, decimals), Quantity.makeUnit(EUR, Option.getOrThrow(Quantity.toScale(scale))))
  )
const scalar: fc.Arbitrary<Quantity.Scalar> = fc.oneof(
  fc.integer({ min: -1000, max: 1000 }),
  fc.bigInt({ min: -(2n ** 64n), max: 2n ** 64n }),
  fc.record({ v: fc.bigInt({ min: -(10n ** 20n), max: 10n ** 20n }), s: fc.integer({ min: -3, max: 6 }) }).map(
    ({ s, v }) => BigDecimal.make(v, s)
  )
)
const ofScalar = (n: Quantity.Scalar): Rational =>
  typeof n === "number" ? ofDecimal(BigDecimal.fromNumberUnsafe(n)) : typeof n === "bigint" ? ofInt(n) : ofDecimal(n)
const runs = { numRuns: Number(process.env.QUANTITY_RUNS ?? 300) }

describe("Quantity operations", () => {
  describe("sign", () => {
    it("agrees with BigDecimal", () => {
      fc.assert(
        fc.property(quantity, (x) => {
          const a = BigDecimal.make(x.amount.value, x.amount.scale)
          strictEqual(Quantity.sign(x), BigDecimal.sign(a))
          strictEqual(Quantity.isZero(x), BigDecimal.isZero(a))
          strictEqual(Quantity.isPositive(x), BigDecimal.isPositive(a))
          strictEqual(Quantity.isNegative(x), BigDecimal.isNegative(a))
          assertTrue(sameValue(Quantity.abs(x), abs(value(x))))
          assertTrue(Quantity.abs(x).unit === x.unit)
        }),
        runs
      )
    })

    it("returns the same object when abs has nothing to change", () => {
      const x = euros("3")
      strictEqual(Quantity.abs(x), x)
      const zero = euros("0")
      strictEqual(Quantity.abs(zero), zero)
    })
  })

  describe("times", () => {
    it("multiplies by a scalar exactly, keeping the unit", () => {
      fc.assert(
        fc.property(quantity, scalar, (x, n) => {
          // each kind of factor has its function
          const r = typeof n === "number"
            ? Option.getOrThrow(Quantity.timesNumber(x, n))
            : typeof n === "bigint"
            ? Quantity.timesBigInt(x, n)
            : Quantity.timesBigDecimal(x, n)
          assertTrue(sameValue(r, mul(value(x), ofScalar(n))))
          assertTrue(r.unit === x.unit)
          const curried = typeof n === "number"
            ? Option.getOrThrow(Quantity.timesNumber(n)(x))
            : typeof n === "bigint"
            ? Quantity.timesBigInt(n)(x)
            : Quantity.timesBigDecimal(n)(x)
          assertTrue(Equal.equals(curried, r))
          // an integer factor gives the same through every function
          if (typeof n === "number" && Number.isSafeInteger(n)) {
            assertTrue(Equal.equals(Quantity.times(x, n as 0), r))
            assertTrue(Equal.equals(Quantity.timesBigInt(x, BigInt(n)), r))
          }
        }),
        runs
      )
    })

    it("reads a number through its shortest decimal form, as BigDecimal.fromNumber does", () => {
      const one = euros("1")
      fc.assert(
        fc.property(
          fc.oneof(
            fc.double({ noNaN: true, noDefaultInfinity: true }),
            fc.double({ min: -1e6, max: 1e6, noNaN: true }),
            fc.integer({ min: -1e9, max: 1e9 }).map((i) => i / 1000),
            fc.integer({ min: -1e9, max: 1e9 }).map((i) => i / 7)
          ),
          (n) => {
            const q = Option.getOrThrow(Quantity.timesNumber(one, n))
            assertTrue(BigDecimal.equals(q.amount, BigDecimal.fromNumberUnsafe(n)), String(n))
          }
        ),
        { numRuns: 20_000 }
      )
    })

    it("reads a non-integer number through its decimal form, and rejects non-finite ones", () => {
      assertTrue(Equal.equals(Quantity.times(euros("30"), 2), euros("60")))
      assertTrue(Equal.equals(Quantity.timesBigDecimal(euros("30"), BigDecimal.fromStringUnsafe("0.1")), euros("3")))
      // a number known only at runtime: Option, None when not finite
      assertNone(Quantity.timesNumber(euros("1"), Number.NaN))
      assertNone(Quantity.timesNumber(euros("1"), Infinity))
      assertNone(Quantity.timesNumber(euros("1"), -Infinity))
      const runtime: number = JSON.parse("0.1")
      assertTrue(Equal.equals(Option.getOrThrow(Quantity.timesNumber(euros("30"), runtime)), euros("3")))
      // untyped code reaching times with them is a defect
      throws(() => Quantity.times(euros("1"), Number.NaN as any))
    })
  })

  describe("round", () => {
    it("rounds to a multiple of the quantum, as the reference does", () => {
      fc.assert(
        fc.property(quantity, positive, mode, (x, quantum, mode) => {
          const r = Option.getOrThrow(Quantity.round(x, { quantum, mode }))
          const k = roundRational(div(value(x), value(quantum)), mode)
          assertTrue(sameValue(r, mul(ofInt(k), value(quantum))))
          assertTrue(r.unit === x.unit)
          // never more than one quantum away
          assertTrue(cmp(abs(sub(value(r), value(x))), value(quantum)) < 0)
        }),
        runs
      )
    })

    it("agrees with BigDecimal.round for a power of ten", () => {
      fc.assert(
        fc.property(quantity, fc.integer({ min: -3, max: 6 }), mode, (x, scale, mode) => {
          const quantum = Quantity.make(BigDecimal.make(1n, scale), euro)
          const expected = BigDecimal.round(
            BigDecimal.make(x.amount.value, x.amount.scale - x.unit.scale),
            { scale, mode }
          )
          assertTrue(sameValue(Option.getOrThrow(Quantity.round(x, { quantum, mode })), ofDecimal(expected)))
        }),
        runs
      )
    })

    it("rounds half the way by the mode", () => {
      const cent = euros("0.01")
      const at = (amount: string, mode: BigDecimal.RoundingMode) =>
        Quantity.format(Option.getOrThrow(Quantity.round(euros(amount), { quantum: cent, mode })))
      strictEqual(at("2.345", "half-even"), "2.34 EUR")
      strictEqual(at("2.355", "half-even"), "2.36 EUR")
      strictEqual(at("-2.345", "half-from-zero"), "-2.35 EUR")
      strictEqual(at("-2.345", "half-ceil"), "-2.34 EUR")
      strictEqual(at("2.341", "ceil"), "2.35 EUR")
      // cash rounding to 5 cents
      strictEqual(
        Quantity.format(
          Option.getOrThrow(Quantity.round(euros("1.12"), { quantum: euros("0.05"), mode: "half-from-zero" }))
        ),
        "1.1 EUR"
      )
    })

    it("returns None for a quantum that is not positive", () => {
      for (const quantum of [euros("0"), euros("-0.01")]) {
        assertNone(Quantity.round(euros("1"), { quantum, mode: "floor" }))
      }
      // dimensions that differ cannot be written typed: untyped, they are a defect
      throws(() => Quantity.round(q("1 €") as any, { quantum: q("1 seat") as any, mode: "floor" }), isQuantityError)
    })
  })

  describe("divide", () => {
    it("is exact, or None when the decimal does not terminate", () => {
      fc.assert(
        fc.property(quantity, quantity, (x, y) => {
          const r = Quantity.divide(x, y)
          const exact = y.amount.value === 0n ? undefined : div(ofDecimal(x.amount), ofDecimal(y.amount))
          if (exact === undefined || !terminates(exact)) {
            assertNone(r)
          } else {
            assertTrue(Option.isSome(r))
            strictEqual(cmp(ofDecimal(r.value.amount), exact), 0)
            assertTrue(Equal.equals(r.value.unit, Quantity.divideUnit(x.unit, y.unit)))
          }
        }),
        runs
      )
      assertNone(Quantity.divide(euros("100"), q("3")))
      assertTrue(Equal.equals(Quantity.divide(euros("100"), q("8")), Option.some(euros("12.5"))))
    })

    it("rounds explicitly with divideRounded", () => {
      fc.assert(
        fc.property(quantity, quantity, fc.integer({ min: -2, max: 8 }), mode, (x, y, scale, mode) => {
          const r = Quantity.divideRounded(x, y, { scale, mode })
          if (y.amount.value === 0n) return assertNone(r)
          assertTrue(Option.isSome(r))
          const k = roundRational(
            mul(div(ofDecimal(x.amount), ofDecimal(y.amount)), ofDecimal(BigDecimal.make(1n, -scale))),
            mode
          )
          strictEqual(cmp(ofDecimal(r.value.amount), ofDecimal(BigDecimal.make(k, scale))), 0)
          assertTrue(Equal.equals(Quantity.divideRounded(y, { scale, mode })(x), r))
        }),
        runs
      )
      const third = Quantity.divideRounded(euros("100"), q("3"), { scale: 2, mode: "half-even" })
      assertTrue(Equal.equals(third, Option.some(euros("33.33"))))
    })
  })

  describe("ratio", () => {
    it("divides two quantities of one dimension into a plain number, exactly or rounded", () => {
      fc.assert(
        fc.property(quantity, quantity, fc.integer({ min: -2, max: 8 }), mode, (x, y, scale, mode) => {
          const zero = value(y).n === 0n
          const exact = zero ? undefined : div(value(x), value(y))
          const r = Quantity.ratio(x, y)
          if (exact === undefined || !terminates(exact)) assertNone(r)
          else strictEqual(cmp(ofDecimal(Option.getOrThrow(r)), exact), 0)
          const rounded = Quantity.ratioRounded(x, y, { scale, mode })
          if (exact === undefined) return assertNone(rounded)
          const k = roundRational(mul(exact, ofDecimal(BigDecimal.make(1n, -scale))), mode)
          strictEqual(cmp(ofDecimal(Option.getOrThrow(rounded)), ofDecimal(BigDecimal.make(k, scale))), 0)
        }),
        runs
      )
      deepStrictEqual(Quantity.ratio(euros("1.5", 3), euros("6000")), Option.some(BigDecimal.make(25n, 2)))
      throws(() => Quantity.ratio(q("1 €") as any, q("1 seat") as any), isQuantityError)
    })
  })

  describe("divideAndRemainder", () => {
    it("truncates: self = quotient × divisor + remainder, the remainder smaller and of self's sign", () => {
      fc.assert(
        fc.property(quantity, quantity, (x, y) => {
          const r = Quantity.divideAndRemainder(x, y)
          if (value(y).n === 0n) return assertNone(r)
          assertTrue(Option.isSome(r))
          const [quotient, remainder] = r.value
          assertTrue(remainder.unit === x.unit)
          strictEqual(cmp(value(x), add(mul(ofInt(quotient), value(y)), value(remainder))), 0)
          assertTrue(cmp(abs(value(remainder)), abs(value(y))) < 0)
          assertTrue(value(remainder).n === 0n || (value(remainder).n < 0n) === (value(x).n < 0n))
        }),
        runs
      )
      const [bags, left] = Option.getOrThrow(Quantity.divideAndRemainder(euros("23"), euros("5")))
      strictEqual(bags, 4n)
      assertTrue(Equal.equals(left, euros("3")))
    })
  })

  describe("allocate", () => {
    const ratios = fc.array(fc.oneof(fc.integer({ min: 0, max: 100 }), fc.bigInt({ min: 0n, max: 2n ** 60n })), {
      minLength: 1,
      maxLength: 8
    }).filter((rs) => rs.some((r) => BigInt(r) > 0n))
    const multiple = fc.tuple(
      positive,
      fc.oneof(fc.bigInt({ min: -1000n, max: 1000n }), fc.bigInt({ min: -(2n ** 64n), max: 2n ** 64n }))
    )

    it("sums back exactly, in quanta, each part within one quantum of its share", () => {
      fc.assert(
        fc.property(multiple, ratios, ([quantum, k], rs) => {
          const x = Quantity.timesBigInt(quantum, k)
          const parts = Option.getOrThrow(Quantity.allocate(x, { ratios: rs, quantum }))
          strictEqual(parts.length, rs.length)
          const total = rs.reduce<bigint>((a, r) => a + BigInt(r), 0n)
          let sum: Rational = ofInt(0n)
          parts.forEach((part, i) => {
            assertTrue(part.unit === x.unit)
            sum = add(sum, value(part))
            assertTrue(isMultipleOf(value(part), value(quantum)))
            const share = div(mul(value(x), ofInt(BigInt(rs[i]))), ofInt(total))
            assertTrue(cmp(abs(sub(value(part), share)), value(quantum)) < 0)
            if (BigInt(rs[i]) === 0n) strictEqual(value(part).n, 0n)
          })
          strictEqual(cmp(sum, value(x)), 0)
        }),
        runs
      )
    })

    it("gives the leftover quanta to the largest remainders, ties to the first", () => {
      const shares = (amount: string, ratios: Array<number>) =>
        Option.getOrThrow(Quantity.allocate(euros(amount), { ratios, quantum: euros("0.01") })).map(Quantity.format)
      deepStrictEqual(shares("100", [1, 1, 1]), ["33.34 EUR", "33.33 EUR", "33.33 EUR"])
      deepStrictEqual(shares("0.05", [3, 7]), ["0.02 EUR", "0.03 EUR"])
      deepStrictEqual(shares("-100", [1, 1, 1]), ["-33.34 EUR", "-33.33 EUR", "-33.33 EUR"])
    })

    it("returns None for bad ratios, a quantum that is not positive, an amount not a whole number of quanta", () => {
      const quantum = euros("0.01")
      for (const rs of [[], [0, 0], [-1, 2], [1.5, 1], [NaN, 1]]) {
        assertNone(Quantity.allocate(euros("1"), { ratios: rs, quantum }))
      }
      assertNone(Quantity.allocate(euros("1"), { ratios: [1], quantum: euros("0") }))
      assertNone(Quantity.allocate(euros("1"), { ratios: [1], quantum: euros("-0.01") }))
      assertNone(Quantity.allocate(euros("1.005"), { ratios: [1, 1], quantum }))
    })

    it("splits into equal parts, the first ones taking the leftover", () => {
      fc.assert(
        fc.property(multiple, fc.integer({ min: 1, max: 12 }), ([quantum, k], n) => {
          const x = Quantity.timesBigInt(quantum, k)
          const parts = Option.getOrThrow(Quantity.split(x, { parts: n, quantum }))
          const allocated = Quantity.allocate(x, { ratios: Array.from({ length: n }, () => 1), quantum })
          assertTrue(Equal.equals(parts, Option.getOrThrow(allocated)))
          const sorted = parts.map(value).sort(cmp)
          assertTrue(cmp(sub(sorted[sorted.length - 1], sorted[0]), value(quantum)) <= 0)
        }),
        runs
      )
      for (const parts of [0, -1, 1.5, NaN]) {
        assertNone(Quantity.split(euros("1"), { parts, quantum: euros("0.01") }))
      }
    })
  })

  describe("partition", () => {
    it("fills the bands in order and sums back exactly", () => {
      const breakpoints = fc.uniqueArray(fc.bigInt({ min: 1n, max: 10n ** 6n }), { minLength: 0, maxLength: 5 }).map(
        (bs) =>
          bs.sort((a, b) => (a < b ? -1 : 1)).map((b) =>
            Quantity.make(BigDecimal.make(b, 2), Quantity.makeUnit(EUR, -1))
          )
      )
      fc.assert(
        fc.property(quantity, breakpoints, (x, bps) => {
          const parts = Option.getOrThrow(Quantity.partition(x, { breakpoints: bps }))
          strictEqual(parts.length, bps.length + 1)
          let sum: Rational = ofInt(0n)
          let lower: Rational = ofInt(0n)
          let full = true
          parts.forEach((part, i) => {
            assertTrue(part.unit === x.unit)
            sum = add(sum, value(part))
            // every band has the sign of x, and only follows full bands
            assertTrue(value(part).n === 0n || (value(part).n < 0n) === (value(x).n < 0n))
            if (value(part).n !== 0n) assertTrue(full)
            if (i < bps.length) {
              const width = sub(value(bps[i]), lower)
              assertTrue(cmp(abs(value(part)), width) <= 0)
              full = cmp(abs(value(part)), width) === 0
              lower = value(bps[i])
            }
          })
          strictEqual(cmp(sum, value(x)), 0)
        }),
        runs
      )
      const tax = Quantity.partition(euros("25000"), { breakpoints: [euros("10000"), euros("20000")] })
      deepStrictEqual(Option.getOrThrow(tax).map(Quantity.format), ["10000 EUR", "10000 EUR", "5000 EUR"])
    })

    it("returns None for breakpoints that do not increase from zero", () => {
      for (const bps of [[euros("0")], [euros("2"), euros("1")], [euros("1"), euros("1")], [euros("-1")]]) {
        assertNone(Quantity.partition(euros("5"), { breakpoints: bps }))
      }
    })
  })

  describe("prorate", () => {
    it("scales by part / whole and rounds once to the quantum", () => {
      fc.assert(
        fc.property(quantity, scalar, scalar, positive, mode, (x, part, whole, quantum, mode) => {
          const r = Quantity.prorate(x, { part, whole, quantum, mode })
          if (ofScalar(whole).n === 0n) return assertNone(r)
          const k = roundRational(div(div(mul(value(x), ofScalar(part)), ofScalar(whole)), value(quantum)), mode)
          assertTrue(Option.isSome(r))
          assertTrue(sameValue(r.value, mul(ofInt(k), value(quantum))))
          assertTrue(r.value.unit === x.unit)
        }),
        runs
      )
      const tenDays = Quantity.prorate(euros("30"), { part: 10, whole: 31, quantum: euros("0.01"), mode: "half-even" })
      assertTrue(Equal.equals(tenDays, Option.some(euros("9.68"))))
    })
  })

  describe("normalize and toCompact", () => {
    it("normalize writes the value in the base unit without trailing zeros", () => {
      fc.assert(
        fc.property(quantity, (x) => {
          const n = Quantity.normalize(x)
          assertTrue(Equal.equals(n, x))
          strictEqual(n.unit.scale, 0)
          assertTrue(n.amount.value === 0n ? n.amount.scale === 0 : n.amount.value % 10n !== 0n)
        }),
        runs
      )
      const fivePercent = Quantity.multiply(q("1000 €"), q("5 %"))
      strictEqual(Quantity.format(fivePercent), "5000 EUR×10^-2")
      assertTrue(Equal.equals(Quantity.encode(Quantity.normalize(fivePercent), finance), Result.succeed("50 €")))
    })

    it("toCompact picks the largest vocabulary unit with an amount of at least one", () => {
      const compact = (x: Quantity.Quantity) =>
        Result.getOrThrow(Quantity.encode(Quantity.toCompact(x, finance), finance))
      strictEqual(compact(euros("1500")), "1.5 k€")
      strictEqual(compact(euros("999")), "999 €")
      strictEqual(compact(euros("0.5", 3)), "500 €")
      strictEqual(compact(euros("0.001")), "0.001 €")
      strictEqual(compact(euros("-2500")), "-2.5 k€")
      fc.assert(
        fc.property(quantity, (x) => {
          const c = Quantity.toCompact(x, finance)
          assertTrue(Equal.equals(c, x))
        }),
        runs
      )
    })
  })

  describe("sumByDimension", () => {
    it("totals each dimension in the unit it first appears in", () => {
      const totals = Quantity.sumByDimension([q("3 €"), q("2 seat"), q("1 k€"), q("1 seat")])
      deepStrictEqual(totals.map((t) => Result.getOrThrow(Quantity.encode(t, finance))), ["1003 €", "3 seat"])
      deepStrictEqual(Quantity.sumByDimension([]), [])
    })
  })

  describe("dual", () => {
    it("data-last agrees with data-first", () => {
      fc.assert(
        fc.property(quantity, quantity, positive, mode, (x, y, quantum, mode) => {
          const same = (a: unknown, b: unknown) => assertTrue(Equal.equals(a, b))
          same(Quantity.ratio(y)(x), Quantity.ratio(x, y))
          same(Quantity.ratioRounded(y, { scale: 2, mode })(x), Quantity.ratioRounded(x, y, { scale: 2, mode }))
          same(Quantity.divideAndRemainder(y)(x), Quantity.divideAndRemainder(x, y))
          same(Quantity.divide(y)(x), Quantity.divide(x, y))
          same(Quantity.round({ quantum, mode })(x), Quantity.round(x, { quantum, mode }))
          same(
            Quantity.prorate({ part: 2, whole: 3, quantum, mode })(x),
            Quantity.prorate(x, { part: 2, whole: 3, quantum, mode })
          )
          same(Quantity.partition({ breakpoints: [quantum] })(x), Quantity.partition(x, { breakpoints: [quantum] }))
          const whole = Option.getOrThrow(Quantity.round(x, { quantum, mode }))
          same(
            Quantity.allocate({ ratios: [1, 2], quantum })(whole),
            Quantity.allocate(whole, { ratios: [1, 2], quantum })
          )
          same(Quantity.split({ parts: 3, quantum })(whole), Quantity.split(whole, { parts: 3, quantum }))
          same(Quantity.toCompact(finance)(x), Quantity.toCompact(x, finance))
        }),
        runs
      )
    })
  })

  describe("equality", () => {
    it("short-cuts on the same object", () => {
      const x = euros("1")
      assertTrue(Quantity.Equivalence(x, x))
      strictEqual(Quantity.Order(x, x), 0)
      assertFalse(Quantity.equals(x, euros("2")))
    })
  })
})

describe("Quantity names of the numeric modules", () => {
  it("floor, ceil and truncate are round in their modes", () => {
    fc.assert(
      fc.property(quantity, positive, (x, quantum) => {
        for (
          const [f, mode] of [[Quantity.floor, "floor"], [Quantity.ceil, "ceil"], [
            Quantity.truncate,
            "to-zero"
          ]] as const
        ) {
          const expected = Option.getOrThrow(Quantity.round(x, { quantum, mode }))
          assertTrue(Equal.equals(Option.getOrThrow(f(x, quantum)), expected))
          assertTrue(Equal.equals(Option.getOrThrow(f(quantum)(x)), expected))
        }
        assertNone(Quantity.floor(x, Quantity.negate(quantum)))
      }),
      runs
    )
  })

  it("remainder is the remainder of divideAndRemainder", () => {
    fc.assert(
      fc.property(quantity, quantity, (x, y) => {
        const both = Quantity.divideAndRemainder(x, y)
        const r = Quantity.remainder(x, y)
        assertTrue(Option.isSome(both) === Option.isSome(r))
        if (Option.isSome(both) && Option.isSome(r)) assertTrue(Equal.equals(r.value, both.value[1]))
      }),
      runs
    )
  })

  it("sumAll sums in the unit of the first", () => {
    fc.assert(
      fc.property(fc.array(quantity, { minLength: 1, maxLength: 20 }), (xs) => {
        const [first, ...rest] = xs
        const total = Quantity.sumAll([first, ...rest])
        assertTrue(total.unit === first.unit)
        assertTrue(Equal.equals(total, rest.reduce((a, b) => Quantity.sum(a, b), first)))
      }),
      runs
    )
  })

  it("formats a dimensionless quantity as its plain value", () => {
    const Rates = Quantity.vocabulary({ "1": { "%": -2, bp: -4 } })
    strictEqual(Quantity.format(Quantity.decodeUnsafe("12.5 %", Rates)), "0.125")
    strictEqual(Quantity.format(Quantity.decodeUnsafe("25 bp", Rates)), "0.0025")
    strictEqual(Quantity.format(Quantity.make(BigDecimal.fromBigInt(3n), Quantity.one)), "3")
    strictEqual(
      Quantity.format(Quantity.make(BigDecimal.fromBigInt(-7n), Quantity.makeUnit(Dimension.dimensionless, 30))),
      "-7e+30"
    )
  })
})

describe("Quantity.makeAccumulator", () => {
  it("sums in place as sum does, in its unit", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(quantity, fc.boolean()), { maxLength: 30 }), (steps) => {
        const unit = Quantity.makeUnit(EUR, 1)
        const acc = Quantity.makeAccumulator(unit)
        let expected = Quantity.make(BigDecimal.fromBigInt(0n), unit)
        for (const [q, minus] of steps) {
          assertTrue(acc.add(q) === acc)
          if (minus) acc.subtract(q).subtract(q)
          expected = minus ? Quantity.subtract(expected, q) : Quantity.sum(expected, q)
        }
        const result = acc.result()
        assertTrue(result.unit === unit)
        assertTrue(Equal.equals(result, expected))
        assertTrue(Equal.equals(acc.reset().result(), Quantity.make(BigDecimal.fromBigInt(0n), unit)))
      }),
      runs
    )
  })

  it("refuses another dimension from untyped code, a defect", () => {
    const acc = Quantity.makeAccumulator(Quantity.makeUnit(EUR))
    throws(() => acc.add(Quantity.make(BigDecimal.fromBigInt(1n), Quantity.makeUnit(Dimension.make("m"))) as any))
  })
})
