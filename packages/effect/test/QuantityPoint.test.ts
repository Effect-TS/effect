import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Equal, Hash, Quantity, QuantityPoint } from "effect"
import * as fc from "fast-check"
import { assertUndefined, defined } from "./utils/outcome.ts"

type Rational = readonly [bigint, bigint]
const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}
const reduce = ([n, d]: Rational): Rational => {
  const g = gcd(n, d) || 1n
  return [n / g, d / g]
}
const add = ([a, b]: Rational, [c, d]: Rational): Rational => reduce([a * d + c * b, b * d])
const mul = ([a, b]: Rational, [c, d]: Rational): Rational => reduce([a * c, b * d])
const neg = ([a, b]: Rational): Rational => [-a, b]
const cmp = ([a, b]: Rational, [c, d]: Rational) => Math.sign(Number(a * d - c * b))
const ten = (k: number): Rational => k >= 0 ? [10n ** BigInt(k), 1n] : [1n, 10n ** BigInt(-k)]
const factor = (u: Quantity.Unit): Rational => mul([u.numerator, u.denominator], ten(u.scale))
const value = (q: Quantity.Quantity): Rational => mul(mul([q.amount.value, 1n], ten(-q.amount.scale)), factor(q.unit))
const terminates = ([, d]: Rational) => {
  let q = d < 0n ? -d : d
  while (q % 2n === 0n) q /= 2n
  while (q % 5n === 0n) q /= 5n
  return q === 1n
}
// The point's value from absolute zero, in kelvins
const absolute = (p: QuantityPoint.Point): Rational => add(value(p.offset), value(p.scale.origin))

const n = (s: string) => BigDecimal.fromStringUnsafe(s)
const K = Quantity.makeUnit(Dimension.make("K"))
const define = (amount: string, unit: Quantity.Unit<{ readonly K: 1 }>) =>
  defined(Quantity.defineUnit(Quantity.make(n(amount), unit)))
const ninth = defined(Quantity.defineUnit(Quantity.make(n("9"), Quantity.one)))
const degreeF = Quantity.divideUnit(define("5", K), ninth)
const third = Quantity.divideUnit(K, defined(Quantity.defineUnit(Quantity.make(n("3"), Quantity.one))))
const kelvin = QuantityPoint.makeScale(K, Quantity.make(n("0"), K), "K")
const celsius = QuantityPoint.makeScale(K, Quantity.make(n("273.15"), K), "°C")
const fahrenheit = QuantityPoint.makeScale(degreeF, Quantity.make(n("459.67"), degreeF), "°F")
const rankine = QuantityPoint.makeScale(degreeF, Quantity.make(n("0"), degreeF), "°R")
const odd = QuantityPoint.makeScale(third, Quantity.make(n("-7"), K), "°X")
const scales = [kelvin, celsius, fahrenheit, rankine, odd]

const decimal = fc.tuple(fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }), fc.integer({ min: 0, max: 3 }))
  .map(([digits, scale]) => BigDecimal.make(digits, scale))
const point = fc.tuple(decimal, fc.constantFrom(...scales)).map(([a, s]) => QuantityPoint.makeUnsafe(a, s))
const difference = fc.tuple(decimal, fc.constantFrom(K, degreeF, third)).map(([a, u]) => Quantity.make(a, u))

describe("QuantityPoint", () => {
  it("knows the fixed points of the temperature scales", () => {
    const c = (s: string) => QuantityPoint.makeUnsafe(n(s), celsius)
    const f = (s: string) => QuantityPoint.makeUnsafe(n(s), fahrenheit)
    assertTrue(Equal.equals(c("100"), f("212")))
    assertTrue(Equal.equals(c("-40"), f("-40")))
    assertTrue(Equal.equals(c("-273.15"), QuantityPoint.makeUnsafe(n("0"), kelvin)))
    strictEqual(Hash.hash(c("0")), Hash.hash(f("32")))
    assertUndefined(QuantityPoint.convert(f("100"), celsius))
    strictEqual(
      QuantityPoint.format(defined(QuantityPoint.convertRounded(f("100"), celsius, { scale: 2, mode: "half-even" }))),
      "37.78 °C"
    )
    // 30 °C − 68 °F = 10 K, a quantity
    assertTrue(Quantity.equals(QuantityPoint.difference(c("30"), f("68")), Quantity.make(n("10"), K)))
    strictEqual(
      QuantityPoint.format(defined(QuantityPoint.translate(c("20"), Quantity.make(n("18"), degreeF)))),
      "30 °C"
    )
  })

  it("differences, translations and order follow the exact points", () => {
    fc.assert(fc.property(point, point, difference, (p, q, d) => {
      strictEqual(cmp(value(QuantityPoint.difference(p, q)), add(absolute(p), neg(absolute(q)))), 0)
      strictEqual(cmp(absolute(defined(QuantityPoint.translate(p, d))), add(absolute(p), value(d))), 0)
      // q = p + (q − p)
      assertTrue(Equal.equals(defined(QuantityPoint.translate(p, QuantityPoint.difference(q, p))), q))
      strictEqual(QuantityPoint.Order(p, q), cmp(absolute(p), absolute(q)))
      strictEqual(Equal.equals(p, q), cmp(absolute(p), absolute(q)) === 0)
      if (Equal.equals(p, q)) strictEqual(Hash.hash(p), Hash.hash(q))
    }))
  })

  it("converts exactly or not at all, and rounds only when asked", () => {
    fc.assert(fc.property(point, fc.constantFrom(...scales), (p, scale) => {
      const degrees = mul(
        add(absolute(p), neg(value(scale.origin))),
        reduce([factor(scale.unit)[1], factor(scale.unit)[0]])
      )
      const converted = QuantityPoint.convert(p, scale)
      strictEqual(Quantity.isDefined(converted), terminates(degrees))
      if (Quantity.isDefined(converted)) {
        assertTrue(Equal.equals(converted, p))
        assertTrue(converted.scale === scale)
      }
      const rounded = defined(QuantityPoint.convertRounded(p, scale, { scale: 2, mode: "floor" }))
      const error = add(absolute(p), neg(absolute(rounded)))
      assertTrue(cmp(error, [0n, 1n]) >= 0 && cmp(error, mul(factor(scale.unit), [1n, 100n])) < 0)
    }))
  })

  it("never goes below a scale's lowest point", () => {
    const zero = { lowest: Quantity.make(n("0"), K) }
    const kelvin0 = QuantityPoint.makeScale(K, Quantity.make(n("0"), K), "K", zero)
    const celsius0 = QuantityPoint.makeScale(K, Quantity.make(n("273.15"), K), "°C", zero)
    const fahrenheit0 = QuantityPoint.makeScale(degreeF, Quantity.make(n("459.67"), degreeF), "°F", zero)
    strictEqual(QuantityPoint.make(n("-300"), celsius0) as unknown, "out-of-domain")
    strictEqual(QuantityPoint.make(n("-1"), kelvin0) as unknown, "out-of-domain")
    strictEqual(QuantityPoint.format(defined(QuantityPoint.make(n("-273.15"), celsius0))), "-273.15 °C")
    const absoluteZero = defined(QuantityPoint.make(n("0"), kelvin0))
    strictEqual(QuantityPoint.translate(absoluteZero, Quantity.make(n("-5"), K)) as unknown, "out-of-domain")
    // Into a scale with a lowest point, from one without: the point is checked there
    strictEqual(QuantityPoint.convert(QuantityPoint.makeUnsafe(n("-1"), kelvin), kelvin0) as unknown, "out-of-domain")
    // Rounded down below absolute zero: -459.67 °F floored to whole degrees is -460 °F
    strictEqual(
      QuantityPoint.convertRounded(absoluteZero, fahrenheit0, { scale: 0, mode: "floor" }) as unknown,
      "out-of-domain"
    )
    strictEqual(
      QuantityPoint.format(
        defined(QuantityPoint.convertRounded(absoluteZero, fahrenheit0, { scale: 0, mode: "ceil" }))
      ),
      "-459 °F"
    )
    // A scale of another dimension than its origin's or lowest point's is refused (from untyped code)
    const m = Quantity.makeUnit(Dimension.make("m"))
    let refused = false
    try {
      QuantityPoint.makeScale(K, Quantity.make(n("1"), m) as any, "x")
    } catch {
      refused = true
    }
    assertTrue(refused)
  })

  it("does not add, scale, or mix points with quantities", () => {
    const p = QuantityPoint.makeUnsafe(n("20"), celsius)
    const m = Quantity.makeUnit(Dimension.make("m"))
    // @ts-expect-error points are not quantities: two readings do not add
    void (() => Quantity.sum(p, p))
    // @ts-expect-error nor are they multiplied
    void (() => Quantity.times(p, 2))
    // @ts-expect-error a point moves by a quantity of its dimension
    void (() => QuantityPoint.translate(p, Quantity.make(n("1"), m)))
    // @ts-expect-error a point moves by a quantity, not by another point
    void (() => QuantityPoint.translate(p, p))
    strictEqual(QuantityPoint.format(p), "20 °C")
  })
})
