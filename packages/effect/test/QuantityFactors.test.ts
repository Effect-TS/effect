import { describe, it } from "@effect/vitest"
import { assertFalse, assertTrue, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Equal, Option, Quantity, QuantitySI, Result, Schema } from "effect"
import * as fc from "fast-check"
import { assertUndefined, defined } from "./utils/outcome.ts"

// Exact rationals: the oracle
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
const cmp = ([a, b]: Rational, [c, d]: Rational) => Math.sign(Number(a * d - c * b))
const ten = (k: number): Rational => k >= 0 ? [10n ** BigInt(k), 1n] : [1n, 10n ** BigInt(-k)]
const mul = ([a, b]: Rational, [c, d]: Rational): Rational => reduce([a * c, b * d])
const factor = (u: Quantity.Unit): Rational => mul([u.numerator, u.denominator], ten(u.scale))
// The value of a quantity in its dimension's base unit
const value = (q: Quantity.Quantity): Rational => mul(mul([q.amount.value, 1n], ten(-q.amount.scale)), factor(q.unit))
// Whether a rational has a finite decimal
const terminates = ([, d]: Rational) => {
  let q = reduce([1n, d])[1]
  while (q % 2n === 0n) q /= 2n
  while (q % 5n === 0n) q /= 5n
  return q === 1n
}

const define = <D extends Dimension.Exponents>(amount: string, unit: Quantity.Unit<D>) =>
  defined(Quantity.defineUnit(Quantity.make(BigDecimal.fromStringUnsafe(amount), unit)))
const m = Quantity.makeUnit(Dimension.make("m"))
const s = Quantity.makeUnit(Dimension.make("s"))
const km = Quantity.makeUnit(Dimension.make("m"), 3)
const mi = define("1609.344", m)
const ft = define("0.3048", m)
const inch = define("0.0254", m)
// a third of a metre: the inverse of 3 per metre
const third = Quantity.invertUnit(define("3", Quantity.invertUnit(m)))
const minute = define("60", s)
const hour = define("3600", s)
const kmh = Quantity.divideUnit(km, hour)
const ms = Quantity.divideUnit(m, s)

const lengthUnits = [m, km, mi, ft, inch, third, Quantity.invertUnit(Quantity.invertUnit(define("1", m)))]
const decimal = fc.tuple(fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }), fc.integer({ min: 0, max: 4 }))
  .map(([digits, scale]) => BigDecimal.make(digits, scale))
const length = fc.tuple(decimal, fc.constantFrom(...lengthUnits)).map(([a, u]) => Quantity.make(a, u))
const positiveLength = fc.tuple(
  fc.bigInt({ min: 1n, max: 10n ** 9n }),
  fc.integer({ min: 0, max: 4 }),
  fc.constantFrom(...lengthUnits)
)
  .map(([digits, scale, u]) => Quantity.make(BigDecimal.make(digits, scale), u))
// Any factor: a positive rational times a power of ten, on metres
const unit = fc.tuple(
  fc.bigInt({ min: 1n, max: 10n ** 6n }),
  fc.bigInt({ min: 1n, max: 10n ** 4n }),
  fc.integer({ min: -4, max: 4 })
)
  .map(([n, d, scale]) =>
    Quantity.divideUnit(
      defined(Quantity.defineUnit(Quantity.make(BigDecimal.make(n, -scale), m))),
      defined(Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(d), Quantity.one)))
    )
  )
const mode = fc.constantFrom<BigDecimal.RoundingMode>("floor", "ceil", "half-even", "half-ceil", "to-zero", "from-zero")

describe("Quantity units with factors", () => {
  it("defines units by positive quantities only", () => {
    assertUndefined(Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(0n), m)))
    assertUndefined(Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(-1n), m)))
    // the same factor is the same unit, however it was reached
    assertTrue(Quantity.UnitEquivalence(define("1000", m), km))
    assertTrue(Quantity.UnitEquivalence(define("1", m), m))
    assertTrue(Quantity.UnitEquivalence(Quantity.divideUnit(define("1000", m), define("3600", s)), kmh))
    strictEqual(Quantity.formatUnit(mi), "m×1609.344")
    strictEqual(Quantity.formatUnit(kmh), "m·s^-1×5/18")
  })

  it("equality, hash and order follow the exact value", () => {
    fc.assert(fc.property(length, length, (x, y) => {
      const c = cmp(value(x), value(y))
      strictEqual(Quantity.equals(x, y), c === 0)
      strictEqual(Quantity.Order(x, y), c)
      if (c === 0) strictEqual(Quantity.hash(x), Quantity.hash(y))
    }))
    // equal values in different units
    const oneMile = Quantity.make(BigDecimal.fromBigInt(1n), mi)
    const inMetres = Quantity.make(BigDecimal.fromStringUnsafe("1609.344"), m)
    const inInches = Quantity.make(BigDecimal.fromBigInt(63360n), inch)
    assertTrue(Equal.equals(oneMile, inMetres) && Equal.equals(oneMile, inInches))
    strictEqual(Quantity.hash(oneMile), Quantity.hash(inInches))
    const speed = Quantity.make(BigDecimal.fromBigInt(36n), kmh)
    assertTrue(Equal.equals(speed, Quantity.make(BigDecimal.fromBigInt(10n), ms)))
  })

  it("sums exactly, in the first unit when the other converts into it exactly", () => {
    fc.assert(fc.property(length, length, (x, y) => {
      const sum = Quantity.sum(x, y)
      strictEqual(cmp(value(sum), reduce([...addR(value(x), value(y))])), 0)
      const difference = Quantity.subtract(x, y)
      strictEqual(cmp(value(difference), addR(value(x), mul(value(y), [-1n, 1n]))), 0)
      // the first operand's unit whenever every amount of the second's converts into it exactly
      if (terminates(reduce([factor(y.unit)[0] * factor(x.unit)[1], factor(y.unit)[1] * factor(x.unit)[0]]))) {
        assertTrue(Quantity.UnitEquivalence(sum.unit, x.unit))
      }
      // the unit depends on the units only, not on the amounts
      const ones = Quantity.sum(
        Quantity.make(BigDecimal.fromBigInt(1n), x.unit),
        Quantity.make(BigDecimal.fromBigInt(1n), y.unit)
      )
      assertTrue(Quantity.UnitEquivalence(sum.unit, ones.unit))
    }))
    const sum = Quantity.sum(
      Quantity.make(BigDecimal.fromBigInt(1n), mi),
      Quantity.make(BigDecimal.fromBigInt(1n), third)
    )
    // neither converts into the other for every amount: a unit dividing both
    strictEqual(cmp(value(sum), addR([1609344n, 1000n], [1n, 3n])), 0)
  })

  it("converts exactly or not at all", () => {
    fc.assert(fc.property(length, fc.constantFrom(...lengthUnits), (x, unit) => {
      const converted = Quantity.convert(x, unit)
      const amount = mul(value(x), reduce([factor(unit)[1], factor(unit)[0]]))
      strictEqual(Quantity.isDefined(converted), terminates(amount))
      if (Quantity.isDefined(converted)) {
        assertTrue(Quantity.UnitEquivalence(converted.unit, unit))
        strictEqual(cmp(value(converted), value(x)), 0)
      }
    }))
    const one = Quantity.make(BigDecimal.fromBigInt(1n), minute)
    assertUndefined(Quantity.convert(one, hour))
    assertTrue(Quantity.isDefined(Quantity.convert(Quantity.make(BigDecimal.fromBigInt(90n), minute), hour)))
  })

  it("converts with explicit rounding, within one step", () => {
    fc.assert(fc.property(length, fc.constantFrom(...lengthUnits), mode, (x, unit, mode) => {
      const rounded = Quantity.convertRounded(x, unit, { scale: 2, mode })
      strictEqual(rounded.amount.scale, 2)
      const error = addR(value(rounded), mul(value(x), [-1n, 1n]))
      const step = mul(factor(unit), [1n, 100n])
      assertTrue(cmp(abs(error), step) < 0)
      if (mode === "floor") assertTrue(cmp(value(rounded), value(x)) <= 0)
      if (mode === "ceil") assertTrue(cmp(value(rounded), value(x)) >= 0)
      const exact = Quantity.convert(x, unit)
      if (Quantity.isDefined(exact) && exact.amount.scale <= 2) assertTrue(Quantity.equals(rounded, exact))
    }))
  })

  it("normalizes to one canonical form per value", () => {
    fc.assert(fc.property(length, length, (x, y) => {
      const nx = Quantity.normalize(x)
      assertTrue(Quantity.equals(nx, x))
      if (Quantity.equals(x, y)) {
        const ny = Quantity.normalize(y)
        assertTrue(Quantity.UnitEquivalence(nx.unit, ny.unit))
        assertTrue(BigDecimal.equals(nx.amount, ny.amount) && nx.amount.scale === ny.amount.scale)
      }
    }))
    // a value with a finite decimal in the base unit is normalized to the base unit
    const n = Quantity.normalize(Quantity.make(BigDecimal.fromBigInt(2n), mi))
    assertTrue(Quantity.UnitEquivalence(n.unit, m))
    strictEqual(Quantity.format(n), "3218.688 m")
  })

  it("defines a unit whose one is the defining quantity", () => {
    fc.assert(fc.property(positiveLength, (q) => {
      const unit = defined(Quantity.defineUnit(q))
      assertTrue(Quantity.equals(Quantity.make(BigDecimal.fromBigInt(1n), unit), q))
      strictEqual(cmp(factor(unit), value(q)), 0)
    }))
    fc.assert(fc.property(length, (q) => {
      strictEqual(Quantity.isDefined(Quantity.defineUnit(q)), q.amount.value > 0n)
    }))
  })

  it("unit algebra is the algebra of the factors, and equal factors are one unit", () => {
    fc.assert(fc.property(unit, unit, fc.integer({ min: -3, max: 3 }), (x, y, n) => {
      strictEqual(cmp(factor(Quantity.multiplyUnit(x, y)), mul(factor(x), factor(y))), 0)
      strictEqual(cmp(factor(Quantity.divideUnit(x, y)), mul(factor(x), reduce([factor(y)[1], factor(y)[0]]))), 0)
      const power = Quantity.powUnit(x, n as 0)
      const expected = n >= 0
        ? reduce([factor(x)[0] ** BigInt(n), factor(x)[1] ** BigInt(n)])
        : reduce([factor(x)[1] ** BigInt(-n), factor(x)[0] ** BigInt(-n)])
      strictEqual(cmp(factor(power), expected), 0)
      // the same factor reached two ways: the same unit, with the same text
      const a = Quantity.multiplyUnit(x, y)
      const b = Quantity.invertUnit(Quantity.multiplyUnit(Quantity.invertUnit(y), Quantity.invertUnit(x)))
      assertTrue(Quantity.UnitEquivalence(a, b))
      strictEqual(Quantity.formatUnit(a), Quantity.formatUnit(b))
      strictEqual(Quantity.UnitEquivalence(x, y), cmp(factor(x), factor(y)) === 0)
    }))
  })

  it("round-trips any unit with a factor through JSON", () => {
    const codec = Schema.toCodecJson(Schema.Quantity)
    fc.assert(fc.property(decimal, unit, (amount, unit) => {
      const q = Quantity.make(amount, unit)
      const back = Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(q))))
      assertTrue(Quantity.UnitEquivalence(back.unit, unit))
      assertTrue(Quantity.equals(back, q))
    }))
    const json = Schema.encodeSync(codec)(Quantity.make(BigDecimal.fromBigInt(1n), kmh)) as { readonly factor: string }
    strictEqual(json.factor, "5/18")
    assertFalse("factor" in (Schema.encodeSync(codec)(Quantity.make(BigDecimal.fromBigInt(1n), km)) as object))
    assertFalse(
      Option.isSome(Schema.decodeUnknownOption(codec)({ amount: "1", dimension: "m", scale: 0, factor: "0" }))
    )
  })

  it("multiplies and divides units with their factors", () => {
    const distance = Quantity.make(BigDecimal.fromBigInt(90n), km)
    const time = Quantity.make(BigDecimal.fromStringUnsafe("1.5"), hour)
    const speed = Quantity.divide(distance, time)
    assertTrue(Quantity.isDefined(speed))
    if (Quantity.isDefined(speed)) {
      assertTrue(Quantity.equals(speed, Quantity.make(BigDecimal.fromBigInt(60n), kmh)))
      assertFalse(Quantity.isDefined(Quantity.convert(speed, ms)))
    }
  })
})

const addR = ([a, b]: Rational, [c, d]: Rational): Rational => reduce([a * d + c * b, b * d])
const abs = ([a, b]: Rational): Rational => [a < 0n ? -a : a, b]

describe("Quantity vocabularies with factors", () => {
  const Travel = Quantity.vocabulary({
    m: { km: 3, mi: "1609.344", ft: "0.3048" },
    s: { min: "60", h: "3600" },
    "1": { third: "1/3" }
  })

  it("reads and writes units with factors exactly", () => {
    fc.assert(fc.property(decimal, fc.constantFrom("m", "km", "mi", "ft", "min", "h", "third"), (amount, token) => {
      const text = `${BigDecimal.format(amount)} ${token}`
      const q = Quantity.decodeUnsafe(text, Travel)
      // written back in its own unit, read back to an equal value
      const written = Quantity.encode(q, Travel)
      assertTrue(written._tag === "Success")
      if (written._tag === "Success") assertTrue(Quantity.equals(Quantity.decodeUnsafe(written.success, Travel), q))
    }))
    assertTrue(Quantity.equals(Quantity.decodeUnsafe("1 mi", Travel), Quantity.decodeUnsafe("5280 ft", Travel)))
  })

  it("fails rather than rounds, unless a precision is given", () => {
    const inHours = Quantity.codec(Travel, { unit: { s: "h" } })
    const minute = Quantity.decodeUnsafe("1 min", Travel)
    strictEqual(Quantity.encode(minute, inHours)._tag, "Failure")
    strictEqual(Quantity.encode(Quantity.decodeUnsafe("90 min", Travel), inHours)._tag, "Success")
    const rounded = Quantity.codec(Travel, { unit: { s: "h" }, precision: { scale: 3, mode: "half-even" } })
    const written = Quantity.encode(minute, rounded)
    assertTrue(written._tag === "Success" && written.success === "0.017 h")
  })

  it("refuses factors that are not positive decimals or fractions", () => {
    for (const factor of ["0", "-1", "1e3", "1/0", "0/3", "1.", ".5", "abc"]) {
      assertTrue(Result.isFailure(Quantity.makeVocabulary({ m: { x: factor } })))
    }
    // @ts-expect-error a factor that is not a positive decimal or fraction
    void (() => Quantity.vocabulary({ m: { x: "-1" } }))
    // @ts-expect-error a factor that is not a positive decimal or fraction
    void (() => Quantity.vocabulary({ m: { x: "1e3" } }))
  })
})

describe("Quantity fractions in text", () => {
  const Travel = Quantity.vocabulary({ m: { km: 3, mi: "1609.344" }, s: { min: "60", h: "3600" } })
  const inHours = Quantity.codec(Travel, { unit: { s: "h", m: "mi" }, fractions: true })
  const exact = Quantity.codec(Travel, { unit: { s: "h", m: "mi" } })
  const token = fc.constantFrom("m", "km", "mi", "s", "min", "h")
  const read = (text: string) => Quantity.decodeUnsafe(text, Travel)

  it("writes any value exactly, as a fraction when it has no finite decimal, and reads it back", () => {
    fc.assert(fc.property(decimal, token, (amount, unit) => {
      const q = read(`${BigDecimal.format(amount)} ${unit}`)
      const written = Quantity.encode(q, inHours)
      assertTrue(Result.isSuccess(written))
      if (Result.isSuccess(written)) {
        assertTrue(Quantity.equals(Quantity.decodeUnsafe(written.success, inHours), q))
        // a fraction exactly when the decimal writer has to fail
        strictEqual(written.success.includes("/"), Result.isFailure(Quantity.encode(q, exact)))
      }
    }))
    strictEqual(Result.getOrThrow(Quantity.encode(read("1 min"), inHours)), "1/60 h")
    strictEqual(Result.getOrThrow(Quantity.encode(read("-10 min"), inHours)), "-1/6 h")
    strictEqual(Result.getOrThrow(Quantity.encode(read("90 min"), inHours)), "1.5 h")
  })

  it("reads fractions only when asked, and exactly", () => {
    assertTrue(Quantity.equals(Quantity.decodeUnsafe("1/60 h", inHours), read("1 min")))
    assertTrue(Quantity.equals(Quantity.decodeUnsafe("5/2 km", inHours), read("2500 m")))
    const reader = Quantity.codec(Travel, { read: { fractions: true } })
    assertTrue(Quantity.equals(Quantity.decodeUnsafe("1/3 h", reader), read("20 min")))
    assertTrue(Result.isFailure(Quantity.decode("1/60 h", Quantity.codec(Travel, {}))))
    assertTrue(Result.isFailure(Quantity.decode("1/0 h", inHours)))
    assertTrue(Result.isFailure(Quantity.decode("1/2/3 h", inHours)))
  })
})

describe("Quantity vocabularies with derived dimensions", () => {
  const Physics = Quantity.vocabulary({
    m: { km: 3 },
    kg: { g: -3 },
    s: { h: "3600" },
    "m^3": { L: -3, mL: -6 },
    "kg·m·s^-2": { N: 0, kN: 3 },
    "m·s^-1": { kmh: "5/18" }
  })
  const read = (text: string) => Quantity.decodeUnsafe(text, Physics)

  it("reads symbols of derived dimensions as units of those dimensions", () => {
    assertTrue(Quantity.equals(read("2 L"), read("0.002 m^3")))
    assertTrue(Quantity.equals(read("1.5 kN"), read("1500 kg·m/s^2")))
    assertTrue(Quantity.equals(read("36 kmh"), read("10 m/s")))
    assertTrue(Quantity.equals(read("90 km/h"), read("25 m/s")))
    strictEqual(Result.getOrThrow(Quantity.encode(read("2.5 L"), Physics)), "2.5 L")
    // typed by the dimension parsed from the key
    const force: Quantity.Unit<Dimension.Divide<{ readonly kg: 1; readonly m: 1 }, { readonly s: 2 }>> = Physics.units.N
    const volume: Quantity.Unit<{ readonly m: 3 }> = Physics.units.L
    assertTrue(
      Quantity.UnitEquivalence(
        force,
        Quantity.divideUnit(
          Quantity.multiplyUnit(Physics.units.kg, Physics.units.m),
          Quantity.powUnit(Physics.units.s, 2)
        )
      )
    )
    assertTrue(Quantity.UnitEquivalence(volume, Quantity.makeUnit(Dimension.pow(Dimension.make("m"), 3), -3)))
  })

  it("refuses derived keys not in normal form or with undeclared names", () => {
    assertTrue(Result.isFailure(Quantity.makeVocabulary({ m: {}, kg: {}, "m·kg": { x: 0 } })))
    assertTrue(Result.isFailure(Quantity.makeVocabulary({ m: {}, "m·s^-1": { x: 0 } })))
    // @ts-expect-error a derived dimension using an undeclared dimension
    void (() => Quantity.vocabulary({ m: {}, "m·s^-1": { x: 0 } }))
  })
})

describe("Quantity compound amounts with factors", () => {
  const Imperial = Quantity.vocabulary({
    m: { km: 3, yd: "0.9144", ft: "0.3048", in: "0.0254" },
    s: { h: "3600", min: "60" }
  })
  const compound = Quantity.codec(Imperial, { read: { compound: true } })
  const read = (text: string) => Quantity.decodeUnsafe(text, Imperial)
  const units = ["km", "m", "yd", "ft", "in"] as const
  const value: Record<string, number> = { km: 1000, m: 1, yd: 0.9144, ft: 0.3048, in: 0.0254 }

  it("reads parts in decreasing units, ordered by their factors, as their exact sum", () => {
    fc.assert(
      fc.property(fc.constantFrom(...units), fc.constantFrom(...units), fc.nat(1000), fc.nat(1000), (a, b, x, y) => {
        const result = Quantity.decode(`${x} ${a} ${y} ${b}`, compound)
        // decreasing units, and a later part less than one of the unit before (`1 h 70 min` is refused)
        strictEqual(Result.isSuccess(result), value[a] > value[b] && y * value[b] < value[a] - 1e-9)
        if (Result.isSuccess(result)) {
          const length = (text: string) => Result.getOrThrow(Quantity.refine(read(text), Dimension.make("m")))
          assertTrue(Quantity.equals(result.success, Quantity.sum(length(`${x} ${a}`), length(`${y} ${b}`))))
        }
      })
    )
    assertTrue(Quantity.equals(Quantity.decodeUnsafe("5 ft 10 in", compound), read("70 in")))
    strictEqual(
      Quantity.formatUnit(Quantity.decodeUnsafe("5 ft 10 in", compound).unit),
      Quantity.formatUnit(Imperial.units.in)
    )
    assertTrue(Quantity.equals(Quantity.decodeUnsafe("-1 h 30 min", compound), read("-90 min")))
  })
})

describe("Quantity reads what people write, and nothing ambiguous", () => {
  const V = Quantity.vocabulary({
    m: { km: 3, "µm": -6 },
    s: { min: "60", h: "3600" },
    kg: {},
    "kg·m^2·s^-3": { W: 0, kW: 3 }
  })
  const lenient = Quantity.codec(V, {})
  const strict = Quantity.codec(V, { read: Quantity.readings.strict })
  const fractions = Quantity.codec(V, { fractions: true })
  const products = Quantity.codec(V, { read: { spaceProduct: true } })
  const ok = (text: string, codec: Quantity.Decoder) => Result.isSuccess(Quantity.decode(text, codec))
  const same = (a: string, b: string, codec: Quantity.Decoder = fractions) =>
    assertTrue(Quantity.equals(Quantity.decodeUnsafe(a, codec), Quantity.decodeUnsafe(b, codec)))

  it("reads mixed numbers and fraction characters as exact fractions", () => {
    const characters: ReadonlyArray<readonly [string, number, number]> = [["½", 1, 2], ["⅓", 1, 3], ["¾", 3, 4], [
      "⅛",
      1,
      8
    ]]
    fc.assert(
      fc.property(
        fc.nat(1000),
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 2, max: 99 }),
        fc.constantFrom(...characters),
        (w, n, d, [c, cn, cd]) => {
          // a whole part before a proper fraction only (`10 000/3` grouped by spaces is no mixed number)
          if (n < d) same(`${w} ${n}/${d} h`, `${w * d + n}/${d} h`)
          else assertFalse(ok(`${w} ${n}/${d} h`, fractions), `${w} ${n}/${d} h`)
          same(`${w}${c} h`, `${w * cd + cn}/${cd} h`)
          same(`-${w}${c} h`, `-${w * cd + cn}/${cd} h`)
        }
      )
    )
    same("½ h", "30 min")
    // not read unless fractions are
    assertFalse(ok("1 1/2 h", lenient))
    assertFalse(ok("½ h", lenient))
    // `5 1/m` stays five per metre, not a mixed number
    same("5 1/m", "5 m^-1")
  })

  it("reads a space between units as their product, when asked", () => {
    const units = ["m", "km", "s", "h", "kg", "kW"] as const
    fc.assert(fc.property(fc.constantFrom(...units), fc.constantFrom(...units), fc.nat(1000), (a, b, x) => {
      fc.pre(a !== b)
      same(`${x} ${a} ${b}`, `${x} ${a}·${b}`, products)
      assertFalse(ok(`${x} ${a} ${b}`, lenient))
      assertFalse(ok(`${x} ${a} ${b}`, strict))
    }))
    same("9.81 m s^-2", "9.81 m/s^2", products)
    same("5 kW h", "18000 kW·s", products)
    // never a compound amount, nor a prefix apart from its unit
    assertFalse(ok("1 km 200 m", products))
    assertFalse(ok("1.5 k m", products))
  })

  it("reads the micro sign and the Greek mu alike, and an en dash as a minus", () => {
    same("5 μm", "5 µm", lenient)
    strictEqual(Result.getOrThrow(Quantity.encode(Quantity.decodeUnsafe("5 μm", lenient), V)), "5 µm")
    same("–5 m", "-5 m", lenient)
    assertFalse(ok("–5 m", strict))
  })

  it("reads a whole part only before a proper fraction: digits grouped by spaces are no mixed number", () => {
    const fr = Quantity.codec(QuantitySI.vocabulary, { ...Quantity.notations.fr, fractions: true })
    for (const input of ["10 000/3 m", "2 500/3 m", "1 5/3 m", "1 0/3 m"]) {
      assertTrue(Result.isFailure(Quantity.decode(input, fr)), input)
    }
    assertTrue(
      Equal.equals(Quantity.decodeUnsafe("1 1/2 m", fr), Quantity.decodeUnsafe("1.5 m", QuantitySI.vocabulary))
    )
    strictEqual(Quantity.format(Quantity.decodeUnsafe("10000/3 m", fr)), "10000 m×1/3")
  })

  it("reads one fraction, its denominator alone: never decimals, groups, an exponent or a second fraction after it", () => {
    for (const notation of [Quantity.notations.en, Quantity.notations.fr, Quantity.notations.de]) {
      const codec = Quantity.codec(QuantitySI.vocabulary, { ...notation, fractions: true })
      for (
        const input of ["1/3.5 m", "1/3,5 m", "1/3 000 m", "1/3e2 m", "3 4/5 6/7 m", "1 2/3 4/5", "1/3¾ m", "1/3½ m"]
      ) {
        assertTrue(Result.isFailure(Quantity.decode(input, codec)), input)
      }
      // a whole part before a fraction character, with or without a space
      for (const input of ["1 ½ m", "1½ m"]) {
        strictEqual(Quantity.format(Quantity.decodeUnsafe(input, codec)), "3 m×0.5", input)
      }
    }
    const before = Quantity.codec(QuantitySI.vocabulary, {
      position: "before",
      fractions: true,
      read: { spaceProduct: true }
    })
    strictEqual(Quantity.format(Quantity.decodeUnsafe("m 1 ⅓", before)), "4 m×1/3")
    // a unit on each side of the amount is refused, not read as a product
    for (const input of ["m 5 km", "m 3/4 km"]) assertTrue(Result.isFailure(Quantity.decode(input, before)), input)
  })
})
