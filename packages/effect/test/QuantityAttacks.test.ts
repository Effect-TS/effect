import { describe, it } from "@effect/vitest"
import { assertTrue } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Equal, Hash, Quantity, QuantityPoint, Result, Schema } from "effect"

const V = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {}, "1": { "%": -2 } })
const fast = <A>(label: string, f: () => A): A => {
  const start = performance.now()
  const result = f()
  const elapsed = performance.now() - start
  assertTrue(elapsed < 200, `${label}: ${elapsed.toFixed(0)} ms`)
  return result
}
// A profile bounding exponents to 1000, below the default: what passes its bound is refused, fast
const bounded1000 = Quantity.codec(V, { read: { maximumExponent: 1000 } })
const refused = (input: string) => {
  const result = fast(input, () => Quantity.decode(input, bounded1000))
  assertTrue(Result.isFailure(result), `${input} was read`)
  assertTrue(/power of ten|safe integer|exponent past/.test(result.failure.message), result.failure.message)
}

describe("Quantity under attack", () => {
  it("refuses units whose power of ten is out of bounds, however it is built", () => {
    refused("1 %^99999999")
    refused("1 k€^99999999·€^-99999999")
    refused("1 k€^4000000000000000·€^-4000000000000000")
    refused("1 m/%^600")
    assertTrue(Result.isFailure(Quantity.parseUnit("%^501", bounded1000)))
    assertTrue(Result.isSuccess(Quantity.decode("1 %^500", bounded1000)))
    // the default bound, 10 000: a unit's exponent (at most 1000) keeps % within it
    assertTrue(Result.isSuccess(Quantity.decode("1 %^1000", V)))
    assertTrue(Result.isSuccess(Quantity.decode("1 k€^2·€^-2", V)))
  })

  it("reads what a profile allows past the default bounds", () => {
    const T = Quantity.vocabulary({ EUR: { "€": 0, "T€": 12 }, "1": { "%": -2 } })
    const wide = Quantity.codec(T, { read: { maximumExponent: 100_000 } })
    // a unit's power of ten past the default bound (10^10800), its exponents within 1000
    assertTrue(Result.isFailure(Quantity.decode("1 T€^900", T)))
    assertTrue(Result.isSuccess(Quantity.decode("1 T€^900", wide)))
    // a unit's exponent is at most 1000, whatever the profile
    assertTrue(Result.isFailure(Quantity.decode("1 %^1001", wide)))
  })

  it("decodes only bounded quantities from JSON", () => {
    const decode = Schema.decodeUnknownResult(Schema.toCodecJson(Schema.Quantity))
    const fails = (input: unknown) => assertTrue(Result.isFailure(fast(JSON.stringify(input), () => decode(input))))
    fails({ amount: "1", dimension: "m", scale: 999999999 })
    fails({ amount: "1", dimension: "m", scale: -1001 })
    fails({ amount: "9".repeat(1001), dimension: "m", scale: 0 })
    fails({ amount: "1e-1001", dimension: "m", scale: 0 })
    assertTrue(Result.isSuccess(decode({ amount: "12.5", dimension: "m", scale: 3 })))
    assertTrue(Result.isSuccess(decode({ amount: "9".repeat(1000), dimension: "m", scale: -1000 })))
  })

  it("keeps the worst bounded operations fast", () => {
    const eur = (text: string) =>
      Result.getOrThrow(Quantity.refine(Quantity.decodeUnsafe(text, V), Dimension.make("EUR")))
    const big = eur("1e1000 €")
    const small = eur("1e-1000 k€")
    fast("sum of extremes", () => Quantity.sum(big, small))
    fast("compare extremes", () => Quantity.isLessThan(small, big))
    fast("format extremes", () => Quantity.encode(Quantity.sum(big, small), V))
    const digits = eur("9".repeat(990) + " €")
    fast("exact ratio of long amounts", () => Quantity.ratio(digits, eur("7".repeat(989) + "3 €")))
  })
})

describe("Quantity under attack, round 2", () => {
  const SIV = Quantity.vocabulary({
    m: { km: 3, nm: -9, mi: "1609.344" },
    s: { min: "60", h: "3600" },
    "1": { "%": -2 }
  })
  const read = (text: string, codec: Quantity.Decoder = SIV) => Quantity.decodeUnsafe(text, codec)
  const encoded = (q: Quantity.Quantity, codec: Quantity.Encoder) => Quantity.encode(q, codec)

  it("merges keep each unit's exact factor", () => {
    const merged = Result.getOrThrow(Quantity.merge(SIV, Quantity.vocabulary({ EUR: { "€": 0 } })))
    for (const text of ["1 h", "1 min", "1 mi", "3 km"]) {
      assertTrue(Quantity.equals(read(text, merged), read(text)), text)
    }
  })

  it("writes zero once, and in its base unit when compacting", () => {
    const tens = Quantity.codec(SIV, { precision: { scale: -1, mode: "half-even" }, read: Quantity.readings.strict })
    const zero = encoded(read("3 m"), tens)
    assertTrue(Result.isSuccess(zero) && zero.success === "0 m")
    assertTrue(Result.isSuccess(Quantity.decode("0 m", tens)))
    const compact = encoded(read("0 m"), Quantity.codec(SIV, { unit: "compact" }))
    assertTrue(Result.isSuccess(compact) && compact.success === "0 m")
  })

  it("never writes a text its own codec refuses", () => {
    const short = Quantity.codec(SIV, { read: { maximumLength: 6 } })
    assertTrue(Result.isFailure(encoded(read("123456 m"), short)))
    assertTrue(
      Result.isFailure(
        encoded(
          read("5 %").pipe(Quantity.times(0)),
          Quantity.codec(Quantity.vocabulary({ m: {} }), { read: { unitless: false } })
        )
      )
    )
    const bounded = Quantity.codec(SIV, { read: { maximumExponent: 1 } })
    const written = encoded(read("5 nm^2"), bounded)
    assertTrue(Result.isSuccess(written) && Result.isSuccess(Quantity.decode(written.success, bounded)))
    // A preferred unit that starts like a number would read as more of the amount
    let refusedPreferred = false
    try {
      // @ts-expect-error a preferred unit is checked at runtime too
      Quantity.codec(SIV, { group: " ", unit: { "s^-1": "1/s" } })
    } catch {
      refusedPreferred = true
    }
    assertTrue(refusedPreferred)
  })

  it("refuses unit exponents past the bound, and later compound parts not less than one of the unit before", () => {
    assertTrue(Result.isFailure(Quantity.decode("5 m^1001", SIV)))
    assertTrue(Result.isSuccess(Quantity.decode("5 m^1000", SIV)))
    const compound = Quantity.codec(SIV, { read: { compound: true } })
    assertTrue(Result.isFailure(Quantity.decode("1 h 70 min", compound)))
    assertTrue(Result.isSuccess(Quantity.decode("1 h 59 min", compound)))
  })

  it("compares, sums and raises far-apart or huge amounts fast, never for seconds", () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    const tiny = Quantity.make(BigDecimal.make(1n, 1e9), m)
    const one = Quantity.make(BigDecimal.make(1n, 0), m)
    fast("order", () => assertTrue(Quantity.Order(tiny, one) === -1 && !Quantity.equals(tiny, one)))
    fast("sum", () => assertTrue(Result.isFailure(Result.try(() => Quantity.sum(tiny, one)))))
    fast("pow", () => assertTrue(Quantity.pow(read("7 km"), 1_000_000_000 as 2) === "out-of-range"))
    fast("pow of a factor", () => assertTrue(Quantity.pow(read("7 mi"), 100_000 as 2) === "out-of-range"))
  })

  it("refuses a unit whose exact factor grows past its bound, at once", () => {
    const J = Quantity.vocabulary({ J: { eV: "0.0000000000000000001602176634" } })
    const text = "1 " + "eV⁹⁹⁹·".repeat(140) + "eV"
    fast("eV product", () => assertTrue(Result.isFailure(Quantity.decode(text, J))))
  })
})

describe("Quantity under attack, round 3", () => {
  const SIV = Quantity.vocabulary({ m: { cm: -2, km: 3 }, s: { ms: -3, min: "60" }, EUR: { "€": 0 } })

  it("refuses symbols and dimension names that would read as part of an amount", () => {
    for (
      const definition of [{ GAS: { CO2: 0 } }, { L: { e3: 3 } }, { L: { "m-1": 0 } }, { CO2: {} }, { L: { "2x": 0 } }]
    ) {
      assertTrue(Result.isFailure(Quantity.makeVocabulary(definition)), JSON.stringify(definition))
    }
  })

  it("reads a unit attached before the amount only when it cannot be a power", () => {
    for (const text of ["cm3", "ms2", "m2", "-m5"]) assertTrue(Result.isFailure(Quantity.decode(text, SIV)), text)
    assertTrue(Result.isSuccess(Quantity.decode("m 2", SIV)))
    assertTrue(Result.isSuccess(Quantity.decode("€12", SIV)))
  })

  it("refuses a grouped integer starting with 0", () => {
    const en = Quantity.codec(SIV, Quantity.notations.en)
    for (const text of ["0,500 m", "00,500 m", "01,234 m"]) {
      assertTrue(Result.isFailure(Quantity.decode(text, en)), text)
    }
    assertTrue(Result.isSuccess(Quantity.decode("0.5 m", en)))
    assertTrue(Result.isFailure(Quantity.decode("0.500 m", Quantity.codec(SIV, Quantity.notations.de))))
  })

  it("reads the fractions a strict codec writes", () => {
    const c = Quantity.codec(SIV, {
      ...Quantity.notations.en,
      fractions: true,
      unit: { s: "min" },
      read: Quantity.readings.strict
    })
    const written = Quantity.encode(Quantity.decodeUnsafe("1234567 s", SIV), c)
    assertTrue(Result.isSuccess(written) && Result.isSuccess(Quantity.decode(written.success, c)))
  })

  it("refuses any-case reading where symbols share a capital", () => {
    for (const symbols of [{ "ς": 0, "σ": 3 }, { "ß": 0, ss: 3 }, { "ı": 0, i: 3 }, { "θ": 0, "ϑ": 3 }]) {
      const V = Quantity.vocabulary({ L: symbols } as any)
      assertTrue(
        Result.isFailure(Quantity.makeCodec(V as any, { read: { anyCase: true } } as any)),
        JSON.stringify(symbols)
      )
    }
  })

  it("raises units to integer powers only, failing with QuantityError", () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    for (const n of [1.5, NaN, Infinity]) {
      const r = Result.try(() => Quantity.powUnit(m, n as 2))
      assertTrue(Result.isFailure(r) && Quantity.isQuantityError(r.failure))
    }
  })
})

describe("Quantity under attack, round 4", () => {
  const L = Quantity.vocabulary({ L: { m: 0, km: 3, ft: "0.3048", mi: "1609.344" }, T: { s: 0 } })
  const unit = (s: string) => Result.getOrThrow(Quantity.parseUnit(s, L))
  // Lengths, their dimension known at compile time
  const q = (amount: BigDecimal.BigDecimal, s: string) =>
    Result.getOrThrow(Quantity.refine(Quantity.make(amount, unit(s)), Dimension.make("L")))
  const one = q(BigDecimal.fromBigInt(1n), "m")

  it("split refuses more parts than a result can hold, instead of exhausting memory", () => {
    for (const parts of [50_000_000, 4294967295, 2 ** 53 - 1]) {
      assertTrue(fast(`split ${parts}`, () => Quantity.split(one, { parts, quantum: one })) === "out-of-domain")
    }
  })

  it("ratio and ratioRounded of amounts far apart are fast, and exact", () => {
    const far = q(BigDecimal.make(1n, 1_000_000), "m")
    const r = fast("ratio", () => Quantity.ratio(far, one))
    assertTrue(Quantity.isDefined(r) && Equal.equals(r, Quantity.make(BigDecimal.make(1n, 1_000_000), Quantity.one)))
    const rr = fast("ratioRounded", () => Quantity.ratioRounded(far, one, { scale: 3, mode: "half-even" }))
    assertTrue(Quantity.isDefined(rr) && BigDecimal.isZero(rr))
    const mixed = Quantity.ratio(q(BigDecimal.fromBigInt(3n), "mi"), q(BigDecimal.fromBigInt(2n), "km"))
    assertTrue(
      Quantity.isDefined(mixed) &&
        Equal.equals(mixed, Quantity.make(BigDecimal.fromStringUnsafe("2.414016"), Quantity.one))
    )
    // 1 km / 1 ft has no finite decimal: exact all the same, 0.3048 of it is 1000
    const kmPerFoot = fast(
      "ratio km/ft",
      () => Quantity.ratio(q(BigDecimal.fromBigInt(1n), "km"), q(BigDecimal.fromBigInt(1n), "ft"))
    )
    assertTrue(Quantity.isDefined(kmPerFoot))
    assertTrue(Equal.equals(
      Quantity.timesBigDecimal(kmPerFoot, BigDecimal.fromStringUnsafe("0.3048")),
      Quantity.make(BigDecimal.fromBigInt(1000n), Quantity.one)
    ))
  })

  it("convertRounded refuses a rounding scale past the digits it can align, whatever its sign", () => {
    for (const scale of [1_000_001, -1_000_001, 9e15]) {
      const r = Result.try(() =>
        Quantity.convertRounded(one, Result.getOrThrow(Quantity.refineUnit(unit("km"), Dimension.make("L"))), {
          scale,
          mode: "floor"
        })
      )
      assertTrue(Result.isFailure(r) && Quantity.isQuantityError(r.failure), `${scale}`)
    }
  })

  it("bound checks fail quantities of another dimension than the bound's", () => {
    const seconds = Quantity.make(BigDecimal.fromBigInt(5n), unit("s"))
    for (
      const check of [
        Schema.isGreaterThanQuantity(one),
        Schema.isGreaterThanOrEqualToQuantity(one),
        Schema.isLessThanQuantity(one),
        Schema.isLessThanOrEqualToQuantity(one),
        Schema.isBetweenQuantity({ minimum: one, maximum: q(BigDecimal.fromBigInt(9n), "m") })
      ]
    ) {
      assertTrue(!Schema.is(Schema.Quantity.check(check))(seconds))
      assertTrue(!Schema.is(Schema.Quantity.check(check))(Quantity.negate(seconds)))
    }
    assertTrue(Schema.is(Schema.Quantity.check(Schema.isGreaterThanQuantity(one)))(q(BigDecimal.fromBigInt(2n), "m")))
    const mixed = Result.try(() => Schema.isBetweenQuantity({ minimum: one, maximum: seconds }))
    assertTrue(Result.isFailure(mixed) && Quantity.isQuantityError(mixed.failure))
  })

  it("refuses symbols and dimension names holding an invisible character", () => {
    for (const symbol of ["m­", "m‎", "m‮", "m\u0007", "m️", "⁠m"]) {
      assertTrue(Result.isFailure(Quantity.makeVocabulary({ L: { [symbol]: 0 } })), JSON.stringify(symbol))
      assertTrue(Result.isFailure(Quantity.makeVocabulary({ [symbol]: { x: 0 } })), JSON.stringify(symbol))
    }
    assertTrue(Result.isSuccess(Quantity.makeVocabulary({ L: { "é": 0, "Å": 1 } })))
  })
})

describe("Quantity under attack, round 5", () => {
  const L = Quantity.vocabulary({ m: { km: 3, mm: -3 }, N: { kN: 3 }, J: { kWh: "3600000" } })
  const unit = (s: string) => Result.getOrThrow(Quantity.parseUnit(s, L))
  // Lengths, their dimension known at compile time
  const q = (amount: string, s: string) =>
    Result.getOrThrow(Quantity.refine(Quantity.make(BigDecimal.fromStringUnsafe(amount), unit(s)), Dimension.make("m")))

  it("schema amounts are written only when they read back", () => {
    const schema = Schema.QuantityFromAmount(unit("m"))
    const far = Quantity.make(BigDecimal.make(7n, 400000), unit("m"))
    assertTrue(Result.isFailure(Result.try(() => Schema.encodeSync(schema)(far))))
    deepStrictEqualText(Schema.encodeSync(schema)(q("1.5", "m")), "1.5")
  })

  it("powers of amounts with trailing zeros stay small, and later operations fast", () => {
    const r = fast("pow", () => Quantity.pow(q("10", "m"), 1_000_000))
    assertTrue(Quantity.isDefined(r))
    if (Quantity.isDefined(r)) {
      fast("format", () => Quantity.format(r))
      fast("twice", () => Quantity.times(r, 2))
    }
    const huge = Quantity.make(BigDecimal.make(10n ** 100000n, 0), unit("m"))
    fast("format of a long amount", () => Quantity.format(huge))
  })

  it("compact units are the compact units of the amounts written: fixed points", () => {
    const whole = Result.getOrThrow(
      Quantity.makeCodec(L, { unit: "compact", precision: { scale: 0, mode: "half-even" } })
    )
    deepStrictEqualText(Result.getOrThrow(Quantity.encode(q("999.6", "m"), whole)), "1 km")
    deepStrictEqualText(Result.getOrThrow(Quantity.encode(q("0.0004", "mm"), whole)), "0 m")
    const compact = Result.getOrThrow(Quantity.makeCodec(L, { unit: "compact" }))
    const perKm = Result.getOrThrow(Quantity.decode("12 kWh/km", compact))
    const written = Result.getOrThrow(Quantity.encode(perKm, compact))
    const again = Result.getOrThrow(Quantity.encode(Result.getOrThrow(Quantity.decode(written, compact)), compact))
    deepStrictEqualText(again, written)
    const tens = Quantity.makeCodec(L, { unit: "compact", precision: { scale: -1, mode: "half-even" } })
    assertTrue(Result.isFailure(tens))
  })
})

function deepStrictEqualText(a: string, b: string) {
  assertTrue(a === b, `${JSON.stringify(a)} !== ${JSON.stringify(b)}`)
}

describe("Quantity under attack, round 6", () => {
  const V = Quantity.vocabulary({ m: { km: 3, mm: -3, third: "1/3" } })
  const fixedPoint = (codec: Quantity.Codec, text: string, written: string) => {
    const first = Result.getOrThrow(Quantity.encode(Result.getOrThrow(Quantity.decode(text, codec)), codec))
    deepStrictEqualText(first, written)
    const again = Result.getOrThrow(Quantity.encode(Result.getOrThrow(Quantity.decode(first, codec)), codec))
    deepStrictEqualText(again, first)
  }

  it("a compact zero is written in the base unit, whatever the factor of the unit chosen", () => {
    const whole = Result.getOrThrow(
      Quantity.makeCodec(V, { unit: "compact", precision: { scale: 0, mode: "half-even" } })
    )
    fixedPoint(whole, "0.1 third", "0 m")
  })

  it("fractions are written as the fixed point of writing what is read", () => {
    const fractions = Result.getOrThrow(Quantity.makeCodec(V, { fractions: true }))
    fixedPoint(fractions, "1/3 km", "1000 third")
    fixedPoint(fractions, "1000/3 m", "1000 third")
    fixedPoint(fractions, "1/7 m", "1/7 m")
  })
})

describe("Quantity under attack, round 7", () => {
  it("base dimension names hold no invisible character, nor any space", () => {
    for (const name of ["m​", "m­", "‮a", "a\u0000b", "a b", "a b", "a⁢b", "a﻿b"]) {
      assertTrue(!Dimension.isValidName(name), JSON.stringify(name))
    }
    assertTrue(Dimension.isValidName("é") && Dimension.isValidName("EUR"))
  })
})

describe("Quantity under attack, round 8", () => {
  it("the JSON codec writes only amounts its reader takes, bounded in normal form", () => {
    const json = Schema.toCodecJson(Schema.Quantity)
    const m = Quantity.makeUnit(Dimension.make("m"))
    const far = Quantity.make(BigDecimal.make(10n ** 999n, -5), m)
    assertTrue(Result.isFailure(Result.try(() => Schema.encodeUnknownSync(json)(far))))
    const near = Quantity.make(BigDecimal.make(10n ** 999n, 1), m)
    const back = Schema.decodeUnknownSync(json)(Schema.encodeUnknownSync(json)(near))
    assertTrue(Quantity.isQuantity(back))
  })
})

describe("Quantity under attack, round 9", () => {
  it("zero aligns with any amount at once, however far its exponent", () => {
    const eur = Quantity.makeUnit(Dimension.make("EUR"))
    const tiny = Quantity.make(BigDecimal.make(1n, 1e9), eur)
    const zero = Quantity.make(BigDecimal.make(0n, 0), eur)
    const start = performance.now()
    assertTrue(Quantity.equals(Quantity.sum(tiny, zero), tiny))
    assertTrue(Quantity.equals(Quantity.subtract(zero, tiny), Quantity.negate(tiny)))
    assertTrue(performance.now() - start < 1000)
  })
})

describe("Quantity under attack, round 10", () => {
  const k = Quantity.makeUnit(Dimension.make("K"))
  it("zero aligns at once with an amount in a unit far from its own", () => {
    const far = Quantity.make(BigDecimal.make(1n, 0), Quantity.makeUnit(Dimension.make("K"), 1_000_000_000))
    const zero = Quantity.make(BigDecimal.make(0n, 0), k)
    assertTrue(Quantity.equals(Quantity.sum(far, zero), far))
  })
  it("a product's exponent past a safe integer is refused with a QuantityError", () => {
    const y = Quantity.make(BigDecimal.make(1n, 2 ** 50), Quantity.one)
    let thrown: unknown
    try {
      Quantity.multiply(y, y)
    } catch (e) {
      thrown = e
    }
    assertTrue(Quantity.isQuantityError(thrown))
  })
  it("a point too far from its scale's origin is refused when made; equality and hashing never fail", () => {
    const scale = QuantityPoint.makeScale(k, Quantity.make(BigDecimal.make(1n, -5_000_000), k), "o")
    assertTrue(Result.isFailure(Result.try(() => QuantityPoint.makeUnsafe(BigDecimal.make(1n, 0), scale))))
    const near = QuantityPoint.makeScale(k, Quantity.make(BigDecimal.make(27315n, 2), k), "°C")
    const p = QuantityPoint.makeUnsafe(BigDecimal.make(1n, 0), near)
    const q = QuantityPoint.makeUnsafe(BigDecimal.make(1n, 0), near)
    assertTrue(Equal.equals(p, q) && Hash.hash(p) === Hash.hash(q))
  })
})

describe("Quantity under attack, round 11", () => {
  const m = Quantity.makeUnit(Dimension.make("m"))
  const quantityError = (f: () => unknown): boolean => {
    try {
      f()
      return false
    } catch (e) {
      return Quantity.isQuantityError(e)
    }
  }
  it("amount exponents and unit scales stay within ±2^50, so every quantity made can be written", () => {
    const at = (digits: bigint, exponent: number) => Quantity.make(BigDecimal.make(digits, -exponent), m)
    const edge = at(1n, 2 ** 50)
    // Results at the edge are written, or refused with a QuantityError: never a quantity that cannot be written
    for (
      const f of [
        () => Quantity.times(edge, 10),
        () => Quantity.sum(at(5n, 2 ** 50), at(5n, 2 ** 50)),
        () => Quantity.timesNumber(at(1n, -(2 ** 50)), 0.5),
        () => Quantity.multiply(edge, edge),
        () => Quantity.normalize(edge)
      ]
    ) {
      let written: boolean
      try {
        const result: unknown = f()
        // An outcome reason is no quantity: only quantities are written
        written = !Quantity.isQuantity(result) || Quantity.format(result).length > 0
      } catch (e) {
        written = Quantity.isQuantityError(e)
      }
      assertTrue(written)
    }
    assertTrue(quantityError(() => at(1n, 2 ** 50 + 1)))
    const far = Quantity.toScale(2 ** 51)
    assertTrue(Quantity.isDefined(far) && quantityError(() => Quantity.makeUnit(Dimension.make("m"), far)))
  })
  it("a unit's power is bounded before it is computed, small factors included", () => {
    const three = Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(3n), m))
    if (!Quantity.isDefined(three)) throw new Error("3 m defines a unit")
    const start = performance.now()
    assertTrue(quantityError(() => Quantity.powUnit(three, 1_000_000_000)))
    assertTrue(performance.now() - start < 1000)
  })
  it("a dimension's exponent past the safe integers is a QuantityError in unit arithmetic", () => {
    const huge = Quantity.makeUnit(Result.getOrThrow(Dimension.parse("m^9007199254740991")))
    assertTrue(quantityError(() => Quantity.multiplyUnit(huge, m)))
  })
})

describe("Quantity under attack, round 12", () => {
  const m = Quantity.makeUnit(Dimension.make("m"))
  const quantityError = (f: () => unknown): boolean => {
    try {
      f()
      return false
    } catch (e) {
      return Quantity.isQuantityError(e)
    }
  }
  it("defined units keep their scale within ±2^50", () => {
    const scale = Quantity.toScale(2 ** 50)
    if (!Quantity.isDefined(scale)) throw new Error("2^50 is a scale")
    const edge = Quantity.makeUnit(Dimension.make("m"), scale)
    assertTrue(quantityError(() => Quantity.defineUnit(Quantity.make(BigDecimal.make(1n, -(2 ** 50)), edge))))
  })
  it("vocabulary scales stay within ±2^50", () => {
    assertTrue(Result.isFailure(Quantity.makeVocabulary({ m: { a: 2 ** 51 } })))
  })
  it("a fraction's power of ten is bounded with its digits, so it is written at once", () => {
    const third = Quantity.defineUnit(Quantity.make(BigDecimal.make(3n, 1_000_000), m))
    if (!Quantity.isDefined(third)) throw new Error("3e-1000000 m defines a unit")
    const start = performance.now()
    assertTrue(quantityError(() => Quantity.invertUnit(third)))
    assertTrue(performance.now() - start < 1000)
  })
})

describe("Quantity under attack, round 13", () => {
  const m = Quantity.makeUnit(Dimension.make("m"))
  it("a codec refuses an amount whose text would pass its length before writing any of it", () => {
    const codec = Quantity.codec(Quantity.vocabulary({ m: {} }), Quantity.notations.fr)
    const start = performance.now()
    assertTrue(Result.isFailure(Quantity.encode(Quantity.make(BigDecimal.make(1n, 2 ** 30), m), codec)))
    assertTrue(Result.isFailure(Quantity.encode(Quantity.make(BigDecimal.make(1n, -(2 ** 30)), m), codec)))
    assertTrue(performance.now() - start < 1000)
  })
  it("sumAll gives one outcome in every order of its terms", () => {
    const a = Quantity.make(BigDecimal.make(1n, -2_000_000), m)
    const b = Quantity.make(BigDecimal.make(1n, 0), m)
    const c = Quantity.negate(a)
    for (const order of [[a, b, c], [a, c, b], [b, a, c], [c, b, a]] as const) {
      assertTrue(Quantity.equals(Quantity.sumAll(order), b))
    }
  })
})

describe("Quantity under attack, round 14", () => {
  it("equal values are made or refused alike, however their digits and units write them", () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    const km = Quantity.makeUnit(Dimension.make("m"), 3)
    const L = 2 ** 50
    const fate = (f: () => unknown): string => {
      try {
        f()
        return "made"
      } catch (e) {
        return Quantity.isQuantityError(e) ? "refused" : "untyped"
      }
    }
    const edge = Quantity.make(BigDecimal.make(1n, -L), m)
    // 10^(L+1) m, written four ways: refused alike
    for (
      const f of [
        () => Quantity.make(BigDecimal.make(1n, -(L + 1)), m),
        () => Quantity.make(BigDecimal.make(10n, -L), m),
        () => Quantity.times(edge, 10),
        () => Quantity.make(BigDecimal.make(1n, -(L - 2)), km)
      ]
    ) assertTrue(fate(f) === "refused")
    // 10^L m, written three ways: made alike
    for (
      const f of [
        () => edge,
        () => Quantity.make(BigDecimal.make(1000n, -(L - 3)), m),
        () => Quantity.make(BigDecimal.make(1n, -(L - 3)), km)
      ]
    ) assertTrue(fate(f) === "made")
  })
})
