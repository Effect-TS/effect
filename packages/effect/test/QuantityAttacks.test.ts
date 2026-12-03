import { describe, it } from "@effect/vitest"
import { assertTrue } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Quantity, Result, Schema } from "effect"

const V = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {}, "1": { "%": -2 } })
const fast = <A>(label: string, f: () => A): A => {
  const start = performance.now()
  const result = f()
  const elapsed = performance.now() - start
  assertTrue(elapsed < 200, `${label}: ${elapsed.toFixed(0)} ms`)
  return result
}
const refused = (input: string) => {
  const result = fast(input, () => Quantity.decode(input, V))
  assertTrue(Result.isFailure(result), `${input} was read`)
  assertTrue(/power of ten|safe integer|exponent past/.test(result.failure.message), result.failure.message)
}

describe("Quantity under attack", () => {
  it("refuses units whose power of ten is out of bounds, however it is built", () => {
    refused("1 %^99999999")
    refused("1 k€^99999999·€^-99999999")
    refused("1 k€^4000000000000000·€^-4000000000000000")
    refused("1 m/%^600")
    assertTrue(Result.isFailure(Quantity.parseUnit("%^501", V)))
    assertTrue(Result.isSuccess(Quantity.decode("1 %^500", V)))
    assertTrue(Result.isSuccess(Quantity.decode("1 k€^2·€^-2", V)))
  })

  it("reads what a profile allows past the default bounds", () => {
    const wide = Quantity.codec(V, { read: { maximumExponent: 100_000 } })
    // a unit's power of ten past the default bound, its exponents within 1000
    assertTrue(Result.isFailure(Quantity.decode("1 k€^900", V)))
    assertTrue(Result.isSuccess(Quantity.decode("1 k€^900", wide)))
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
