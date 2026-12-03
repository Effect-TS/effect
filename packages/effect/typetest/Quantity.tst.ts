import { BigDecimal, Dimension, pipe, Quantity, Result, Schema } from "effect"
import { describe, expect, it } from "tstyche"

const EUR = Quantity.makeUnit(Dimension.make("EUR"))
const seat = Quantity.makeUnit(Dimension.make("seat"))
const m = Quantity.makeUnit(Dimension.make("m"))
const amount = BigDecimal.fromBigInt(1n)
const euros = Quantity.make(amount, EUR)
const metres = Quantity.make(amount, m)
const seats = Quantity.make(amount, seat)
const parsed = Quantity.decodeUnsafe("1 EUR", Quantity.vocabulary({ EUR: {} }))

describe("Quantity", () => {
  it("computes the dimension of products and quotients", () => {
    expect(euros).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    const price = Quantity.make(amount, Quantity.divideUnit(EUR, seat))
    expect(price).type.toBe<Quantity.Quantity<{ readonly EUR: 1; readonly seat: -1 }>>()
    expect(Quantity.multiply(price, seats)).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.divide(euros, seats)).type.toBe<
      Quantity.Outcome<
        Quantity.Quantity<{ readonly EUR: 1; readonly seat: -1 }>,
        "division-by-zero" | "non-terminating"
      >
    >()
    expect(Quantity.powUnit(m, 2)).type.toBe<Quantity.Unit<{ readonly m: 2 }>>()
    expect(Quantity.one).type.toBe<Quantity.Unit<{}>>()
  })

  it("accepts operands of one dimension", () => {
    expect(Quantity.sum(euros, Quantity.make(amount, Quantity.makeUnit(Dimension.make("EUR"), 3)))).type.toBe<
      Quantity.Quantity<{ readonly EUR: 1 }>
    >()
    expect(euros.pipe(Quantity.subtract(euros))).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.convert(euros, Quantity.makeUnit(Dimension.make("EUR"), 3))).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly EUR: 1 }>, "non-terminating">
    >()
    expect(Quantity.isLessThan(euros, euros)).type.toBe<boolean>()
    expect(Quantity.clamp(euros, { minimum: euros, maximum: euros })).type.toBe<
      Quantity.Quantity<{ readonly EUR: 1 }>
    >()
    expect(Quantity.makeReducerSum(EUR).combineAll([euros])).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
  })

  it("rejects operands of different dimensions", () => {
    expect(Quantity.sum).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.subtract).type.not.toBeCallableWith(euros, Quantity.make(amount, Quantity.divideUnit(EUR, seat)))
    expect(Quantity.convert).type.not.toBeCallableWith(euros, m)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.min).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.clamp).type.not.toBeCallableWith(euros, { minimum: metres, maximum: metres })
    expect(Quantity.sum).type.not.toBeCallableWith(euros, parsed)
    expect(Quantity.makeReducerSum(EUR).combine).type.not.toBeCallableWith(euros, metres)
  })

  it("infers the dimension of an inline constructor call in either position", () => {
    type R = Quantity.Quantity<{ readonly EUR: 1 }>
    const kilo = Quantity.makeUnit(Dimension.make("EUR"), 3)
    const fresh = () => Quantity.make(amount, kilo)
    expect(Quantity.sum(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.sum(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.sum(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.sum(fresh(), euros)).type.toBe<R>()
    expect(Quantity.subtract(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.subtract(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.subtract(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.subtract(fresh(), euros)).type.toBe<R>()
    expect(Quantity.min(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.min(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.min(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.min(fresh(), euros)).type.toBe<R>()
    expect(Quantity.max(Quantity.make(amount, kilo), euros)).type.toBe<R>()
    expect(Quantity.max(euros, Quantity.make(amount, kilo))).type.toBe<R>()
    expect(Quantity.max(Quantity.make(amount, kilo), Quantity.make(amount, EUR))).type.toBe<R>()
    expect(Quantity.max(fresh(), euros)).type.toBe<R>()
    expect(Quantity.convert(Quantity.make(amount, kilo), EUR)).type.toBe<Quantity.Outcome<R, "non-terminating">>()
    expect(Quantity.convert(euros, Quantity.makeUnit(Dimension.make("EUR"), 3))).type.toBe<
      Quantity.Outcome<R, "non-terminating">
    >()
    expect(Quantity.convert(Quantity.make(amount, kilo), Quantity.makeUnit(Dimension.make("EUR"), -3))).type.toBe<
      Quantity.Outcome<R, "non-terminating">
    >()
    expect(Quantity.isLessThan(Quantity.make(amount, kilo), euros)).type.toBe<boolean>()
    expect(Quantity.isGreaterThanOrEqualTo(euros, Quantity.make(amount, kilo))).type.toBe<boolean>()
    expect(Quantity.clamp(Quantity.make(amount, kilo), { minimum: euros, maximum: euros })).type.toBe<R>()
    expect(Quantity.between(Quantity.make(amount, kilo), { minimum: euros, maximum: euros })).type.toBe<boolean>()
    expect(Quantity.sum(Quantity.make(amount, kilo))(euros)).type.toBe<R>()
    expect(pipe(Quantity.make(amount, kilo), Quantity.sum(euros))).type.toBe<R>()
  })

  it("rejects mismatched operands in either position", () => {
    const perSeat = Quantity.make(amount, Quantity.divideUnit(EUR, seat))
    expect(Quantity.sum).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.sum).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.sum).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.sum).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.sum).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.sum).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.subtract).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.subtract).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.subtract).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.min).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.min).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.min).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.min).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.min).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.min).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.max).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.max).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.max).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.max).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.max).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.max).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.isLessThan).type.not.toBeCallableWith(metres, euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(euros, perSeat)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(Quantity.make(amount, m), euros)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(euros, Quantity.make(amount, m))
    expect(Quantity.convert).type.not.toBeCallableWith(metres, EUR)
    expect(Quantity.convert).type.not.toBeCallableWith(Quantity.make(amount, m), EUR)
    expect(Quantity.convert).type.not.toBeCallableWith(parsed, EUR)
    expect(Quantity.clamp).type.not.toBeCallableWith(metres, { minimum: euros, maximum: euros })
    expect(Quantity.between).type.not.toBeCallableWith(euros, { minimum: metres, maximum: metres })
    expect(Quantity.sum(euros)).type.not.toBeCallableWith(metres)
    expect(Quantity.sum(euros)).type.not.toBeCallableWith(perSeat)
  })

  it("refuses quantities of a dimension known only at runtime, so that nothing can meet two and throw", () => {
    const other = Quantity.decodeUnsafe("1 m", Quantity.vocabulary({ m: {} }))
    expect(Quantity.sum).type.not.toBeCallableWith(parsed, other)
    expect(Quantity.sum).type.not.toBeCallableWith(parsed, parsed)
    expect(Quantity.subtract).type.not.toBeCallableWith(parsed, parsed)
    expect(Quantity.isLessThan).type.not.toBeCallableWith(parsed, parsed)
    expect(Quantity.min).type.not.toBeCallableWith(parsed, parsed)
    expect(Quantity.ratio).type.not.toBeCallableWith(parsed, parsed)
    expect(Quantity.divideAndRemainder).type.not.toBeCallableWith(parsed, parsed)
    expect(Quantity.clamp).type.not.toBeCallableWith(parsed, { minimum: parsed, maximum: parsed })
    expect(Quantity.between).type.not.toBeCallableWith(parsed, { minimum: parsed, maximum: parsed })
    expect(Quantity.sum(parsed)).type.not.toBeCallableWith(parsed)
    expect(Quantity.sum).type.not.toBeCallableWith(euros, parsed)
    expect(Quantity.sum).type.not.toBeCallableWith(parsed, euros)
    expect(Quantity.convert).type.not.toBeCallableWith(parsed, EUR)
    expect(Quantity.allocate).type.not.toBeCallableWith(parsed, { ratios: [1], quantum: parsed })
    // refined, they combine
    const price = Quantity.refine(parsed, Dimension.make("EUR"))
    expect(price).type.toBe<Result.Result<Quantity.Quantity<{ readonly EUR: 1 }>, Quantity.QuantityError>>()
    // operations that combine dimensions take them as they are
    expect(Quantity.multiply(parsed, parsed)).type.toBe<Quantity.Quantity<{ readonly EUR: number }>>()
    expect(Quantity.times(parsed, 2)).type.toBe<Quantity.Quantity<{ readonly EUR: number }>>()
    expect(Quantity.format(parsed)).type.toBe<string>()
  })

  it("refines a unit read at runtime", () => {
    const unit = Quantity.parseUnitUnsafe("EUR", Quantity.vocabulary({ EUR: {} }))
    expect(unit).type.toBe<Quantity.Unit<Dimension.Exponents>>()
    expect(Quantity.refineUnit(unit, Dimension.make("EUR"))).type.toBe<
      Result.Result<Quantity.Unit<{ readonly EUR: 1 }>, Quantity.QuantityError>
    >()
    expect(pipe(unit, Quantity.refineUnit(Dimension.make("EUR")))).type.toBe<
      Result.Result<Quantity.Unit<{ readonly EUR: 1 }>, Quantity.QuantityError>
    >()
  })

  it("keeps runtime dimensions wide until refined", () => {
    expect(parsed).type.toBe<Quantity.Quantity<{ readonly EUR: number }>>()
    expect(euros).type.toBeAssignableTo<Quantity.Quantity>()
    expect(parsed).type.not.toBeAssignableTo<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.refine(parsed, Dimension.make("EUR"))).type.toBe<
      Result.Result<Quantity.Quantity<{ readonly EUR: 1 }>, Quantity.QuantityError>
    >()
    const Price = Schema.Quantity.pipe(Schema.refine(Quantity.hasDimension(Dimension.make("EUR"))))
    expect<typeof Price.Type>().type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
  })
})

describe("Quantity.vocabulary", () => {
  it("types the units of a literal definition", () => {
    const Billing = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, seat: {}, "1": { "%": -2 } })
    expect(Billing.units["k€"]).type.toBe<Quantity.Unit<{ readonly EUR: 1 }>>()
    expect(Billing.units.EUR).type.toBe<Quantity.Unit<{ readonly EUR: 1 }>>()
    expect(Billing.units.seat).type.toBe<Quantity.Unit<{ readonly seat: 1 }>>()
    expect(Billing.units["%"]).type.toBe<Quantity.Unit<{}>>()
    expect(Billing).type.toBeAssignableTo<Quantity.Vocabulary>()
    expect(Quantity.make(amount, Billing.units["k€"])).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.makeVocabulary({ EUR: { "€": 0 } })).type.toBe<
      Result.Result<Quantity.Vocabulary<Quantity.UnitTable>, Quantity.QuantityError>
    >()
  })
  it("accepts aliases: several symbols for one unit", () => {
    const Money = Quantity.vocabulary({ USD: { "$": 0, "US$": 0 } })
    expect(Money.units["$"]).type.toBe<Quantity.Unit<{ readonly USD: 1 }>>()
    expect(Money.units["US$"]).type.toBe<Quantity.Unit<{ readonly USD: 1 }>>()
    expect(Quantity.codec(Money, { unit: { USD: "US$" } })).type.toBeAssignableTo<Quantity.Vocabulary>()
  })

  it("rejects inconsistent literal definitions at compile time", () => {
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ "a b": {} })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ "m²": {} })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ EUR: { "k €": 3 } })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ EUR: { x: 0 }, USD: { x: 0 } })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ EUR: {}, seat: { EUR: 2 } })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ EUR: { "k€": 1.5 } })
    // and accepts their consistent neighbours
    expect(Quantity.vocabulary).type.toBeCallableWith({ EUR: { x: 0 }, USD: { y: 0 } })
    expect(Quantity.vocabulary).type.toBeCallableWith({ EUR: { "€": 0, "k€": 3 } })
  })
  it("cannot be replaced by a plain object", () => {
    expect(Quantity.decodeUnsafe).type.not.toBeCallableWith("1 EUR", { EUR: {} })
  })
})

describe("Quantity operations", () => {
  type R = Quantity.Quantity<{ readonly EUR: 1 }>
  const kilo = Quantity.makeUnit(Dimension.make("EUR"), 3)
  const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), EUR)
  const perSeat = Quantity.make(amount, Quantity.divideUnit(EUR, seat))
  it("keeps the dimension, in either argument position and data-last", () => {
    // `None` where the parameters cannot be honoured: a quantum that is not positive, bad ratios or parts
    expect(Quantity.round(euros, { quantum: cent, mode: "half-even" })).type.toBe<
      Quantity.Outcome<R, "out-of-domain">
    >()
    expect(Quantity.round(Quantity.make(amount, kilo), { quantum: Quantity.make(amount, EUR), mode: "floor" })).type
      .toBe<Quantity.Outcome<R, "out-of-domain">>()
    expect(pipe(euros, Quantity.round({ quantum: cent, mode: "ceil" }))).type.toBe<
      Quantity.Outcome<R, "out-of-domain">
    >()
    expect(Quantity.allocate(euros, { ratios: [1, 2n], quantum: cent })).type.toBe<
      Quantity.Outcome<Array<R>, "division-by-zero" | "out-of-domain">
    >()
    expect(Quantity.split(Quantity.make(amount, kilo), { parts: 3, quantum: cent })).type.toBe<
      Quantity.Outcome<Array<R>, "division-by-zero" | "out-of-domain">
    >()
    expect(Quantity.partition(euros, { breakpoints: [cent, Quantity.make(amount, kilo)] })).type.toBe<
      Quantity.Outcome<Array<R>, "out-of-domain">
    >()
    expect(Quantity.prorate(euros, { part: 10, whole: 31n, quantum: cent, mode: "half-even" })).type.toBe<
      Quantity.Outcome<R, "division-by-zero" | "out-of-domain">
    >()
    expect(Quantity.divideAndRemainder(euros, Quantity.make(amount, kilo))).type.toBe<
      Quantity.Outcome<readonly [quotient: bigint, remainder: R], "division-by-zero">
    >()
    expect(Quantity.ratio(Quantity.make(amount, kilo), euros)).type.toBe<
      Quantity.Outcome<BigDecimal.BigDecimal, "division-by-zero" | "non-terminating">
    >()
    expect(Quantity.ratioRounded(euros, cent, { scale: 2, mode: "half-even" })).type.toBe<
      Quantity.Outcome<BigDecimal.BigDecimal, "division-by-zero" | "out-of-range">
    >()
    expect(Quantity.times(euros, 3)).type.toBe<R>()
    expect(Quantity.abs(euros)).type.toBe<R>()
    expect(Quantity.normalize(euros)).type.toBe<R>()
    expect(Quantity.divideRounded(euros, seats, { scale: 2, mode: "floor" })).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly EUR: 1; readonly seat: -1 }>, "division-by-zero" | "out-of-range">
    >()
  })
  it("rejects quanta, breakpoints, and operands of another dimension", () => {
    expect(Quantity.round).type.not.toBeCallableWith(euros, { quantum: metres, mode: "floor" })
    expect(Quantity.round).type.not.toBeCallableWith(perSeat, { quantum: cent, mode: "floor" })
    expect(Quantity.round).type.not.toBeCallableWith(parsed, { quantum: cent, mode: "floor" })
    expect(Quantity.allocate).type.not.toBeCallableWith(euros, { ratios: [1], quantum: metres })
    expect(Quantity.split).type.not.toBeCallableWith(metres, { parts: 2, quantum: cent })
    expect(Quantity.partition).type.not.toBeCallableWith(euros, { breakpoints: [cent, metres] })
    expect(Quantity.prorate).type.not.toBeCallableWith(euros, { part: 1, whole: 2, quantum: metres, mode: "floor" })
    expect(Quantity.ratio).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.ratio).type.not.toBeCallableWith(perSeat, euros)
    expect(Quantity.ratioRounded).type.not.toBeCallableWith(euros, metres, { scale: 2, mode: "floor" })
    expect(Quantity.divideAndRemainder).type.not.toBeCallableWith(metres, euros)
  })
  it("requires an explicit rounding mode", () => {
    expect(Quantity.round).type.not.toBeCallableWith(euros, { quantum: cent })
    expect(Quantity.prorate).type.not.toBeCallableWith(euros, { part: 1, whole: 2, quantum: cent })
    expect(Quantity.divideRounded).type.not.toBeCallableWith(euros, seats, { scale: 2 })
    expect(Quantity.ratioRounded).type.not.toBeCallableWith(euros, cent, { scale: 2 })
  })
})

describe("Quantity.codec", () => {
  const Billing = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, seat: {} })

  it("keeps the vocabulary's units, in either position", () => {
    expect(Quantity.codec(Billing, Quantity.notations.fr).units["k€"]).type.toBe<Quantity.Unit<{ readonly EUR: 1 }>>()
    expect(pipe(Billing, Quantity.codec({ ...Quantity.notations.de, unit: "compact" })).units["€"]).type.toBe<
      Quantity.Unit<{ readonly EUR: 1 }>
    >()
  })

  it("rejects inconsistent options at compile time", () => {
    expect(Quantity.codec).type.not.toBeCallableWith(Billing, { decimal: ",", group: "," })
    expect(Quantity.codec).type.not.toBeCallableWith(Billing, { group: "x" })
    expect(Quantity.codec).type.not.toBeCallableWith(Billing, { unit: { EUR: "M€" } })
    expect(Quantity.codec).type.not.toBeCallableWith(Billing, { unit: { EUR: "seat" } })
    expect(Quantity.codec).type.not.toBeCallableWith(Billing, { precision: { scale: 2 } })
    expect(Quantity.codec).type.toBeCallableWith(Billing, { decimal: ",", group: ".", unit: { EUR: "k€" } })
  })
})

describe("Quantity.merge", () => {
  const Finance = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
  const Physics = Quantity.vocabulary({ m: { km: 3 } })

  it("types the units of both sides, in either style", () => {
    const both = Quantity.merge(Finance, Physics)
    expect(both).type.toBe<
      Result.Result<Quantity.Vocabulary<typeof Finance.units & typeof Physics.units>, Quantity.QuantityError>
    >()
    expect(pipe(Finance, Quantity.merge(Physics))).type.toBe<typeof both>()
  })

  it("rejects a symbol of two dimensions at compile time", () => {
    const Distances = Quantity.vocabulary({ m: { "k€": 3 } })
    expect(Quantity.merge).type.not.toBeCallableWith(Finance, Distances)
    expect(Quantity.merge).type.toBeCallableWith(Finance, Finance)
  })
})

describe("Quantity encoders and decoders", () => {
  const Finance = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
  const Trade = Quantity.vocabulary({ EUR: { "€": 0 }, seat: {} })
  const de = { decimal: ",", group: "." } as const
  const write = Quantity.encoder(Finance, { ...de, precision: { scale: 2, mode: "half-even" } })
  const read = Quantity.decoder(Finance, { ...de, read: Quantity.readings.strict })

  it("separates writing from reading", () => {
    expect(Quantity.encode(euros, write)).type.toBe<Result.Result<string, Quantity.QuantityError>>()
    expect(Quantity.decode("1,5 €", read)).type.toBe<
      Result.Result<Quantity.Quantity<{ readonly EUR: number }>, Quantity.QuantityError>
    >()
    expect(Quantity.decode).type.not.toBeCallableWith("1,5 €", write)
    expect(Quantity.encode).type.not.toBeCallableWith(euros, read)
    expect(Quantity.encoder).type.not.toBeCallableWith(Finance, { read: Quantity.readings.strict })
    expect(Quantity.decoder).type.not.toBeCallableWith(Finance, { precision: { scale: 2, mode: "half-even" } })
  })

  it("writes only the dimensions of its units", () => {
    expect(Quantity.encode).type.not.toBeCallableWith(metres, write)
    expect(Quantity.encode).type.not.toBeCallableWith(Quantity.multiply(euros, seats), write)
    expect(Quantity.encode).type.toBeCallableWith(Quantity.multiply(euros, seats), Trade)
    // a quantity read at runtime is checked when written
    expect(Quantity.encode).type.toBeCallableWith(parsed, write)
  })

  it("is contravariant in what an encoder writes, covariant in what a decoder reads", () => {
    // an encoder of more dimensions stands for one of fewer, not the other way
    expect(Trade).type.toBeAssignableTo<Quantity.Encoder<"EUR">>()
    expect(Finance).type.not.toBeAssignableTo<Quantity.Encoder<"EUR" | "seat">>()
    // a decoder of fewer units stands for one of more, not the other way
    expect(Finance).type.toBeAssignableTo<Quantity.Decoder<{ readonly "€": Quantity.Unit<{ readonly EUR: 1 }> }>>()
    expect(Finance).type.not.toBeAssignableTo<Quantity.Decoder<typeof Trade.units>>()
    // the unparameterized types take any of them
    expect(write).type.toBeAssignableTo<Quantity.Encoder>()
    expect(read).type.toBeAssignableTo<Quantity.Decoder>()
    expect(Trade).type.toBeAssignableTo<Quantity.Codec>()
    expect(Trade).type.toBeAssignableTo<Quantity.Vocabulary>()
  })

  it("pairs an encoder and a decoder only when what one writes the other reads", () => {
    const paired = Quantity.codec(write, read)
    expect(paired).type.toBeAssignableTo<Quantity.Codec<typeof Finance.units>>()
    expect(Quantity.decode("1,5 €", paired)).type.toBe<
      Result.Result<Quantity.Quantity<{ readonly EUR: number }>, Quantity.QuantityError>
    >()
    // different marks
    expect(Quantity.codec).type.not.toBeCallableWith(write, Quantity.decoder(Finance, { decimal: "," }))
    expect(Quantity.codec).type.not.toBeCallableWith(Quantity.encoder(Finance, { position: "before" }), read)
    // a dimension written and not read
    const tradeWriter = Quantity.encoder(Trade, de)
    expect(Quantity.codec).type.not.toBeCallableWith(tradeWriter, read)
    expect(Quantity.codec).type.toBeCallableWith(write, Quantity.decoder(Trade, de))
    // marks known only at runtime cannot be checked: build both from one codec
    const runtime = Result.getOrThrow(Quantity.makeCodec(Finance, de))
    expect(Quantity.codec).type.not.toBeCallableWith(runtime, runtime)
  })

  it("refuses at compile time every option that could fail when built", () => {
    expect(Quantity.codec).type.not.toBeCallableWith(Finance, { precision: { scale: 2, minimum: 3, mode: "floor" } })
    expect(Quantity.codec).type.toBeCallableWith(Finance, { precision: { scale: 3, minimum: 2, mode: "floor" } })
    expect(Quantity.codec).type.not.toBeCallableWith(Finance, { precision: { scale: 1.5, mode: "floor" } })
    expect(Quantity.codec).type.not.toBeCallableWith(Finance, { precision: { "m s": { scale: 2, mode: "floor" } } })
    expect(Quantity.codec).type.toBeCallableWith(Finance, { precision: { EUR: { scale: 2, mode: "floor" } } })
    expect(Quantity.codec).type.not.toBeCallableWith(Finance, { read: { maximumExponent: -1 } })
    const bound: number = 10
    expect(Quantity.codec).type.not.toBeCallableWith(Finance, { read: { maximumLength: bound } })
    const typo = { scientific: true, hexadecimal: true }
    expect(Quantity.codec).type.not.toBeCallableWith(Finance, { read: typo })
    // in pipelines, checked against the base's units
    expect(pipe(Finance, Quantity.codec({ precision: { EUR: { scale: 2, mode: "floor" } } }))).type.toBeAssignableTo<
      Quantity.Codec
    >()
    // options known only at runtime go through makeCodec, which returns a Result
    expect(Quantity.makeCodec(Finance, { read: { maximumLength: bound } })).type.toBeAssignableTo<
      Result.Result<Quantity.Codec, Quantity.QuantityError>
    >()
  })
})

describe("Quantity: no undesirable state", () => {
  const runtime: number = 12

  it("multiplies by each kind of factor through its own function", () => {
    expect(Quantity.times(euros, 12)).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.times).type.not.toBeCallableWith(euros, runtime)
    expect(Quantity.times).type.not.toBeCallableWith(euros, 1.5)
    expect(Quantity.times).type.not.toBeCallableWith(euros, 2n)
    expect(Quantity.timesBigInt(euros, 2n)).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.timesBigDecimal(euros, amount)).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.timesNumber(euros, runtime)).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly EUR: 1 }>, "out-of-domain">
    >()
  })

  it("builds units of integer scales only", () => {
    expect(Quantity.makeUnit(Dimension.make("EUR"), 3)).type.toBe<Quantity.Unit<{ readonly EUR: 1 }>>()
    expect(Quantity.makeUnit).type.not.toBeCallableWith(Dimension.make("EUR"), 0.5)
    expect(Quantity.makeUnit).type.not.toBeCallableWith(Dimension.make("EUR"), runtime)
    expect(Quantity.toScale(runtime)).type.toBe<Quantity.Outcome<Quantity.Scale, "out-of-domain">>()
    expect(Quantity.makeUnit).type.toBeCallableWith(Dimension.make("EUR"), 3 as Quantity.Scale)
    expect(EUR.scale).type.toBe<Quantity.Scale>()
    expect(Quantity.powUnit).type.not.toBeCallableWith(EUR, runtime)
  })
})

describe("Quantity.sumAll", () => {
  it("sums a non-empty collection of one dimension known at compile time", () => {
    expect(Quantity.sumAll([euros, euros])).type.toBe<Quantity.Quantity<{ readonly EUR: 1 }>>()
    expect(Quantity.sumAll).type.not.toBeCallableWith([])
    expect(Quantity.sumAll).type.not.toBeCallableWith([euros, metres])
    expect(Quantity.sumAll).type.not.toBeCallableWith([parsed, parsed])
  })

  it("rounds and divides with the names of the numeric modules", () => {
    expect(Quantity.floor(euros, euros)).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly EUR: 1 }>, "out-of-domain">
    >()
    expect(Quantity.ceil).type.not.toBeCallableWith(euros, metres)
    expect(Quantity.remainder(euros, euros)).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly EUR: 1 }>, "division-by-zero">
    >()
    expect(Quantity.truncate).type.not.toBeCallableWith(parsed, parsed)
  })
})

describe("Quantity.merge of codecs", () => {
  const Finance = Quantity.vocabulary({ EUR: { "€": 0 } })
  const Physics = Quantity.vocabulary({ m: { km: 3 } })
  it("refuses at compile time two codecs that write numbers differently", () => {
    const fr = Quantity.codec(Finance, Quantity.notations.fr)
    expect(Quantity.merge).type.not.toBeCallableWith(fr, Quantity.codec(Physics, Quantity.notations.de))
    expect(Quantity.merge).type.toBeCallableWith(fr, Quantity.codec(Physics, Quantity.notations.fr))
    expect(Quantity.merge).type.toBeCallableWith(fr, Physics)
  })
})

describe("Quantity reading in any case", () => {
  const Prefixes = Quantity.vocabulary({ length: { m: 0, M: 6 } })
  const Plain = Quantity.vocabulary({ length: { m: 0, km: 3 } })
  it("does not compile for symbols that differ only by case", () => {
    expect(Quantity.codec).type.not.toBeCallableWith(Prefixes, { read: { anyCase: true } })
    expect(Quantity.decoder).type.not.toBeCallableWith(Prefixes, { read: { anyCase: true } })
    expect(Quantity.codec).type.toBeCallableWith(Prefixes, { read: { anyCase: false } })
    expect(Quantity.codec).type.toBeCallableWith(Plain, { read: { anyCase: true } })
    expect(Quantity.makeCodec).type.toBeCallableWith(Prefixes, { read: { anyCase: true } })
  })
})

describe("Quantity: review of the literal checks", () => {
  it("refuses literals a safe integer may not hold, and names read back as amounts", () => {
    expect(Quantity.makeUnit).type.not.toBeCallableWith(Dimension.make("EUR"), 9007199254740992)
    expect(Quantity.times).type.not.toBeCallableWith(euros, 1152921504606846976)
    expect(Quantity.makeUnit(Dimension.make("EUR"), 999999999999999)).type.toBe<Quantity.Unit<{ readonly EUR: 1 }>>()
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ "a b": {} })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ EUR: { "007": 0 } })
    expect(Quantity.vocabulary).type.not.toBeCallableWith({ EUR: { e: 9007199254740992 } })
    expect(Quantity.vocabulary).type.toBeCallableWith({ EUR: { "€7": 0 } })
  })
})

describe("Quantity.equalsWithin", () => {
  it("compares quantities and tolerances of one dimension", () => {
    expect(Quantity.equalsWithin(euros, euros, euros)).type.toBe<boolean>()
    expect(Quantity.equalsWithin).type.not.toBeCallableWith(euros, metres, euros)
    expect(Quantity.equalsWithin).type.not.toBeCallableWith(euros, euros, metres)
    expect(Quantity.equalsWithin).type.not.toBeCallableWith(parsed, parsed, parsed)
  })
})

describe("Quantity.defineUnit and convertRounded", () => {
  it("keeps the dimension of the defining quantity", () => {
    const m = Quantity.makeUnit(Dimension.make("m"))
    const mile = Quantity.defineUnit(Quantity.make(BigDecimal.fromStringUnsafe("1609.344"), m))
    expect(mile).type.toBe<Quantity.Outcome<Quantity.Unit<{ readonly m: 1 }>, "out-of-domain">>()
    const metres = Quantity.make(BigDecimal.fromBigInt(1n), m)
    expect(Quantity.convertRounded(metres, m, { scale: 2, mode: "half-even" })).type.toBe<
      Quantity.Quantity<{ readonly m: 1 }>
    >()
    expect(Quantity.convertRounded).type.not.toBeCallableWith(metres, Quantity.makeUnit(Dimension.make("s")), {
      scale: 2,
      mode: "half-even"
    })
  })
})

describe("pow", () => {
  const m = Quantity.makeUnit(Dimension.make("m"))
  const three = Quantity.make(BigDecimal.fromBigInt(3n), m)
  it("raises the dimension", () => {
    expect(Quantity.pow(three, 2)).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly m: 2 }>, "division-by-zero" | "non-terminating" | "out-of-range">
    >()
    expect(Quantity.pow(three, -1)).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly m: -1 }>, "division-by-zero" | "non-terminating" | "out-of-range">
    >()
    expect(three.pipe(Quantity.pow(3))).type.toBe<
      Quantity.Outcome<Quantity.Quantity<{ readonly m: 3 }>, "division-by-zero" | "non-terminating" | "out-of-range">
    >()
  })
  it("refuses non-integer and runtime exponents", () => {
    expect(Quantity.pow).type.not.toBeCallableWith(three, 1.5)
    expect(Quantity.pow).type.not.toBeCallableWith(three, 2 as number)
  })
})
