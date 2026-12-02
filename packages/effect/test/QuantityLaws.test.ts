/**
 * The category laws of units and conversions: the units of a dimension form a
 * groupoid (identity, composition, inverses), the operations of each level
 * are natural for its conversions, products are a functor, and equality is a
 * congruence.
 */
import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Equal, Option, Quantity, QuantityPoint } from "effect"
import * as fc from "fast-check"

const n = (s: string) => BigDecimal.fromStringUnsafe(s)
const define = <D extends Dimension.Exponents>(amount: string, unit: Quantity.Unit<D>) =>
  Option.getOrThrow(Quantity.defineUnit(Quantity.make(n(amount), unit)))
const by = (k: string) => Option.getOrThrow(Quantity.defineUnit(Quantity.make(n(k), Quantity.one)))

const m = Quantity.makeUnit(Dimension.make("m"))
const s = Quantity.makeUnit(Dimension.make("s"))
const lengths = [
  m,
  Quantity.makeUnit(Dimension.make("m"), 3),
  define("1609.344", m),
  define("0.3048", m),
  Quantity.divideUnit(m, by("3")),
  Quantity.divideUnit(m, by("7"))
]
const times = [s, define("60", s), define("3600", s), Quantity.divideUnit(s, by("3"))]

const decimal = fc.tuple(fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }), fc.integer({ min: 0, max: 3 }))
  .map(([digits, scale]) => BigDecimal.make(digits, scale))
const length = fc.tuple(decimal, fc.constantFrom(...lengths)).map(([a, u]) => Quantity.make(a, u))
const duration = fc.tuple(decimal, fc.constantFrom(...times)).map(([a, u]) => Quantity.make(a, u))
const lengthUnit = fc.constantFrom(...lengths)
const timeUnit = fc.constantFrom(...times)

// Same value, written in the same unit
const same = (x: Quantity.Quantity, y: Quantity.Quantity) =>
  assertTrue(Quantity.equals(x, y) && Quantity.UnitEquivalence(x.unit, y.unit))

describe("Quantity: the units of a dimension form a groupoid", () => {
  it("identity: converting to its own unit changes nothing", () => {
    fc.assert(fc.property(length, (q) => same(Option.getOrThrow(Quantity.convert(q, q.unit)), q)))
  })

  it("composition: through a unit, or straight, gives the same result", () => {
    fc.assert(fc.property(length, lengthUnit, lengthUnit, (q, u, v) => {
      const through = Option.flatMap(Quantity.convert(q, u), (a) => Quantity.convert(a, v))
      if (Option.isSome(through)) same(Option.getOrThrow(Quantity.convert(q, v)), through.value)
    }))
  })

  it("inverses: converting back gives the quantity back", () => {
    fc.assert(fc.property(length, lengthUnit, (q, u) => {
      const there = Quantity.convert(q, u)
      if (Option.isSome(there)) same(Option.getOrThrow(Quantity.convert(there.value, q.unit)), q)
    }))
  })

  it("exactness is a property of the value, not of the route", () => {
    fc.assert(fc.property(length, lengthUnit, lengthUnit, (q, u, v) => {
      const a = Quantity.convert(q, u)
      if (Option.isSome(a)) {
        strictEqual(Option.isSome(Quantity.convert(a.value, v)), Option.isSome(Quantity.convert(q, v)))
      }
    }))
  })
})

describe("Quantity: linear operations are natural for conversions", () => {
  it("sum, difference and scaling commute with conversion", () => {
    fc.assert(fc.property(length, length, lengthUnit, fc.integer({ min: -50, max: 50 }), (a, b, u, k) => {
      const ca = Quantity.convert(a, u)
      const cb = Quantity.convert(b, u)
      if (Option.isNone(ca) || Option.isNone(cb)) return
      assertTrue(
        Quantity.equals(Option.getOrThrow(Quantity.convert(Quantity.sum(a, b), u)), Quantity.sum(ca.value, cb.value))
      )
      assertTrue(
        Quantity.equals(
          Option.getOrThrow(Quantity.convert(Quantity.subtract(a, b), u)),
          Quantity.subtract(ca.value, cb.value)
        )
      )
      same(
        Option.getOrThrow(Quantity.convert(Quantity.timesBigInt(a, BigInt(k)), u)),
        Quantity.timesBigInt(ca.value, BigInt(k))
      )
      strictEqual(Quantity.Order(a, b), Quantity.Order(ca.value, cb.value))
    }))
  })
})

describe("Quantity: products are a functor", () => {
  it("the product of conversions converts the product", () => {
    fc.assert(fc.property(length, duration, lengthUnit, timeUnit, (a, b, u, v) => {
      const ca = Quantity.convert(a, u)
      const cb = Quantity.convert(b, v)
      if (Option.isNone(ca) || Option.isNone(cb)) return
      const product = Quantity.multiply(a, b)
      same(
        Option.getOrThrow(Quantity.convert(product, Quantity.multiplyUnit(u, v))),
        Quantity.multiply(ca.value, cb.value)
      )
      // identity and composition of units
      assertTrue(Quantity.UnitEquivalence(Quantity.multiplyUnit(u, Quantity.one), u))
      assertTrue(
        Quantity.UnitEquivalence(
          Quantity.multiplyUnit(Quantity.multiplyUnit(u, v), u),
          Quantity.multiplyUnit(u, Quantity.multiplyUnit(v, u))
        )
      )
      assertTrue(Quantity.UnitEquivalence(Quantity.multiplyUnit(u, Quantity.invertUnit(u)), Quantity.one))
    }))
  })
})

describe("Quantity: equality is a congruence", () => {
  it("equal operands give equal results", () => {
    fc.assert(fc.property(length, length, lengthUnit, duration, (a, b, u, t) => {
      const a2 = Quantity.convert(a, u)
      if (Option.isNone(a2)) return
      // a and a2 are equal values in different units
      assertTrue(Equal.equals(a, a2.value))
      assertTrue(Quantity.equals(Quantity.sum(a, b), Quantity.sum(a2.value, b)))
      assertTrue(Quantity.equals(Quantity.sum(b, a), Quantity.sum(b, a2.value)))
      assertTrue(Quantity.equals(Quantity.multiply(a, t), Quantity.multiply(a2.value, t)))
      strictEqual(Quantity.Order(a, b), Quantity.Order(a2.value, b))
      strictEqual(Quantity.hash(a), Quantity.hash(a2.value))
    }))
  })
})

describe("QuantityPoint: affine operations are natural for affine conversions", () => {
  const K = Quantity.makeUnit(Dimension.make("K"))
  const degreeF = Quantity.divideUnit(define("5", K), by("9"))
  const scales = [
    QuantityPoint.makeScale(K, Quantity.make(n("0"), K), "K"),
    QuantityPoint.makeScale(K, Quantity.make(n("273.15"), K), "°C"),
    QuantityPoint.makeScale(degreeF, Quantity.make(n("459.67"), degreeF), "°F"),
    QuantityPoint.makeScale(Quantity.divideUnit(K, by("3")), Quantity.make(n("-7"), K), "°X")
  ]
  const scale = fc.constantFrom(...scales)
  const point = fc.tuple(decimal, scale).map(([a, sc]) => QuantityPoint.make(a, sc))
  const difference = fc.tuple(decimal, fc.constantFrom(K, degreeF)).map(([a, u]) => Quantity.make(a, u))

  it("the scales of a dimension form a groupoid", () => {
    fc.assert(fc.property(point, scale, scale, (p, x, y) => {
      assertTrue(Equal.equals(Option.getOrThrow(QuantityPoint.convert(p, p.scale)), p))
      const through = Option.flatMap(QuantityPoint.convert(p, x), (a) => QuantityPoint.convert(a, y))
      if (Option.isSome(through)) {
        assertTrue(Equal.equals(Option.getOrThrow(QuantityPoint.convert(p, y)), through.value))
      }
      const there = QuantityPoint.convert(p, x)
      if (Option.isSome(there)) {
        assertTrue(Equal.equals(Option.getOrThrow(QuantityPoint.convert(there.value, p.scale)), p))
      }
    }))
  })

  it("translation and difference commute with conversion; order is preserved", () => {
    fc.assert(fc.property(point, point, difference, scale, (p, q, d, x) => {
      const cp = QuantityPoint.convert(p, x)
      const cq = QuantityPoint.convert(q, x)
      if (Option.isNone(cp) || Option.isNone(cq)) return
      assertTrue(Quantity.equals(QuantityPoint.difference(cp.value, cq.value), QuantityPoint.difference(p, q)))
      assertTrue(Equal.equals(QuantityPoint.translate(cp.value, d), QuantityPoint.translate(p, d)))
      strictEqual(QuantityPoint.Order(cp.value, cq.value), QuantityPoint.Order(p, q))
    }))
  })
})

describe("Quantity: the instances generic code relies on obey their laws", () => {
  const scalar = fc.tuple(fc.bigInt({ min: -(10n ** 6n), max: 10n ** 6n }), fc.integer({ min: 0, max: 3 }))
    .map(([digits, scale]) => BigDecimal.make(digits, scale))
  const eq = (x: Quantity.Quantity, y: Quantity.Quantity) => assertTrue(Quantity.equals(x, y))

  it("sums form a commutative group within a dimension (makeReducerSum is its monoid)", () => {
    fc.assert(fc.property(length, length, length, lengthUnit, (a, b, c, u) => {
      const R = Quantity.makeReducerSum(u)
      eq(R.combine(R.combine(a, b), c), R.combine(a, R.combine(b, c)))
      eq(R.combine(a, b), R.combine(b, a))
      eq(R.combine(a, R.initialValue), a)
      eq(R.combine(R.initialValue, a), a)
      eq(Quantity.sum(a, Quantity.negate(a)), R.initialValue)
      eq(R.combineAll([a, b, c]), Quantity.sum(Quantity.sum(a, b), c))
    }))
  })

  it("plain numbers act on quantities as on a vector space (a module over the decimals)", () => {
    fc.assert(fc.property(length, length, scalar, scalar, (a, b, k, l) => {
      const t = Quantity.timesBigDecimal
      eq(t(Quantity.sum(a, b), k), Quantity.sum(t(a, k), t(b, k)))
      eq(t(a, BigDecimal.sum(k, l)), Quantity.sum(t(a, k), t(a, l)))
      eq(t(a, BigDecimal.multiply(k, l)), t(t(a, l), k))
      same(t(a, BigDecimal.fromBigInt(1n)), a)
    }))
  })

  it("the order is total and compatible with sums", () => {
    fc.assert(fc.property(length, length, length, (a, b, c) => {
      const o = Quantity.Order
      strictEqual(o(a, b), -o(b, a) || 0)
      if (o(a, b) <= 0 && o(b, c) <= 0) assertTrue(o(a, c) <= 0)
      // translation invariance: a ≤ b ⇒ a + c ≤ b + c
      if (o(a, b) <= 0) assertTrue(o(Quantity.sum(a, c), Quantity.sum(b, c)) <= 0)
    }))
  })
})

describe("Quantity combiners", () => {
  it("max and min are associative, commutative, idempotent, and agree with Order across units", () => {
    fc.assert(fc.property(length, length, length, (a, b, c) => {
      for (const C of [Quantity.makeCombinerMax(), Quantity.makeCombinerMin()]) {
        same(C.combine(C.combine(a, b), c), C.combine(a, C.combine(b, c)))
        assertTrue(Quantity.equals(C.combine(a, b), C.combine(b, a)))
        same(C.combine(a, a), a)
      }
      const max = Quantity.makeCombinerMax().combine(a, b)
      assertTrue(Quantity.Order(max, a) >= 0 && Quantity.Order(max, b) >= 0)
      assertTrue(max === a || max === b)
    }))
    strictEqual(Quantity.makeCombinerMax(), Quantity.makeCombinerMax())
  })
})

describe("Quantity.pow", () => {
  const exponent = fc.integer({ min: -3, max: 3 })
  const power = (q: Quantity.Quantity, n: number) => Quantity.pow(q as Quantity.Quantity<{}>, n as 2)
  const eq = (x: Quantity.Quantity, y: Quantity.Quantity) => assertTrue(Quantity.equals(x, y))
  it("agrees with repeated products, composes, and distributes over products", () => {
    fc.assert(fc.property(length, length, exponent, exponent, (a, b, m, n) => {
      if (n >= 0) {
        let product: Quantity.Quantity = Quantity.make(BigDecimal.fromBigInt(1n), Quantity.one)
        for (let i = 0; i < n; i++) product = Quantity.multiply(product, a)
        eq(Option.getOrThrow(power(a, n)), product)
        // (ab)^n = a^n b^n
        eq(
          Option.getOrThrow(power(Quantity.multiply(a, b), n)),
          Quantity.multiply(Option.getOrThrow(power(a, n)), Option.getOrThrow(power(b, n)))
        )
      }
      // (a^m)^n = a^(mn), whenever both sides are defined
      const left = Option.flatMap(power(a, m), (x) => power(x, n))
      const right = power(a, m * n)
      if (Option.isSome(left) && Option.isSome(right)) eq(left.value, right.value)
      // a^n × a^-n = 1 when the inverse is exact
      const direct = power(a, n)
      const inverse = power(a, -n)
      if (Option.isSome(direct) && Option.isSome(inverse)) {
        eq(Quantity.multiply(direct.value, inverse.value), Quantity.make(BigDecimal.fromBigInt(1n), Quantity.one))
      }
    }))
  })
  it("is None only for a negative power of zero or an inverse with no finite decimal", () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    const of = (n: bigint) => Quantity.make(BigDecimal.fromBigInt(n), m)
    assertTrue(Option.isNone(Quantity.pow(of(0n), -1)))
    assertTrue(Option.isNone(Quantity.pow(of(3n), -1)))
    assertTrue(
      Quantity.equals(
        Option.getOrThrow(Quantity.pow(of(0n), 0)),
        Quantity.make(BigDecimal.fromBigInt(1n), Quantity.one)
      )
    )
    assertTrue(
      Quantity.equals(
        Option.getOrThrow(Quantity.pow(of(8n), -1)),
        Quantity.make(BigDecimal.fromStringUnsafe("0.125"), Quantity.invertUnit(m))
      )
    )
  })
})
