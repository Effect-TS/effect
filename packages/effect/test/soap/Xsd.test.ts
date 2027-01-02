import { assert, describe, it } from "@effect/vitest"
import { BigDecimal, DateTime, Effect, Option, Schema } from "effect"
import { Xsd } from "effect/soap"

const decodeText = <S extends Schema.Top>(schema: S, text: string) => Schema.decodeUnknownEffect(schema)(text)

const encodeText = <S extends Schema.Top>(schema: S, value: S["Type"]) => Schema.encodeEffect(schema)(value)

const failure = <A, R>(effect: Effect.Effect<A, Schema.SchemaError, R>) =>
  Effect.map(Effect.flip(effect), (error) => error.message)

describe("Xsd", () => {
  describe("numbers and binary values", () => {
    it.effect("maps XSD decimals", () =>
      Effect.gen(function*() {
        const decimal = (text: string) => Effect.map(decodeText(Xsd.Decimal, text), BigDecimal.format)
        assert.strictEqual(yield* decimal("100.50"), "100.5")
        assert.strictEqual(yield* decimal("+.5"), "0.5")
        assert.strictEqual(yield* decimal("-0.0012"), "-0.0012")
        assert.strictEqual(yield* decimal("7."), "7")
        assert.strictEqual(yield* failure(decimal("1e3")), "Expected an xs:decimal")
        assert.strictEqual(yield* failure(decimal("")), "Expected an xs:decimal")
        assert.strictEqual(yield* failure(decimal(".")), "Expected an xs:decimal")
        assert.strictEqual(yield* encodeText(Xsd.Decimal, BigDecimal.make(10050n, 2)), "100.50")
        assert.strictEqual(yield* encodeText(Xsd.Decimal, BigDecimal.make(-5n, 4)), "-0.0005")
        assert.strictEqual(yield* encodeText(Xsd.Decimal, BigDecimal.make(5n, -3)), "5000")
        assert.strictEqual(yield* encodeText(Xsd.Decimal, BigDecimal.make(0n, -3)), "0")
        assert.strictEqual(
          yield* encodeText(Xsd.Decimal, BigDecimal.fromStringUnsafe("1e20")),
          "100000000000000000000"
        )

        const totalDigits = Schema.is(Xsd.Decimal.check(Xsd.isTotalDigits(4)))
        assert.isTrue(totalDigits(BigDecimal.fromStringUnsafe("1234")))
        assert.isTrue(totalDigits(BigDecimal.fromStringUnsafe("0.0012")))
        assert.isTrue(totalDigits(BigDecimal.fromStringUnsafe("12.30000")))
        assert.isFalse(totalDigits(BigDecimal.fromStringUnsafe("12345")))
        assert.isFalse(totalDigits(BigDecimal.fromStringUnsafe("0.00012")))
        assert.isFalse(totalDigits(BigDecimal.fromStringUnsafe("1e4")))
        const fractionDigits = Schema.is(Xsd.Decimal.check(Xsd.isFractionDigits(1)))
        assert.isTrue(fractionDigits(BigDecimal.fromStringUnsafe("1.50")))
        assert.isFalse(fractionDigits(BigDecimal.fromStringUnsafe("1.05")))
      }))

    it.effect("maps XSD integers", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* decodeText(Xsd.Int, " -2147483648 "), -2147483648)
        assert.strictEqual(
          yield* failure(decodeText(Xsd.Int, "2147483648")),
          "Expected a value between -2147483648 and 2147483647"
        )
        assert.strictEqual(yield* failure(decodeText(Xsd.Int, "1.0")), "Expected an xs:int")
        assert.strictEqual(yield* decodeText(Xsd.Short, "-32768"), -32768)
        assert.strictEqual(
          yield* failure(decodeText(Xsd.Short, "32768")),
          "Expected a 16-bit integer"
        )
        assert.strictEqual(yield* failure(decodeText(Xsd.Byte, "128")), "Expected an 8-bit integer")
        assert.strictEqual(yield* decodeText(Xsd.Long, "9223372036854775807"), 9223372036854775807n)
        assert.strictEqual(
          yield* failure(decodeText(Xsd.Long, "9223372036854775808")),
          "Expected a 64-bit integer"
        )
        assert.strictEqual(yield* decodeText(Xsd.Integer, "+0012"), 12n)
        assert.strictEqual(yield* encodeText(Xsd.Integer, -12n), "-12")
        assert.strictEqual(yield* decodeText(Xsd.NonNegativeInteger, "0"), 0n)
        assert.isTrue((yield* failure(decodeText(Xsd.NonNegativeInteger, "-1"))).startsWith("Expected a value"))
        assert.isTrue((yield* failure(decodeText(Xsd.PositiveInteger, "0"))).startsWith("Expected a value"))
      }))

    it.effect("maps binary values", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(
          yield* decodeText(Xsd.Base64Binary, "\n  SGVs\n  bG8=\n"),
          new TextEncoder().encode("Hello")
        )
        assert.strictEqual(yield* encodeText(Xsd.Base64Binary, new TextEncoder().encode("Hello")), "SGVsbG8=")
        assert.strictEqual(
          yield* failure(decodeText(Xsd.Base64Binary, "SGVsbG8")),
          "Expected an xs:base64Binary"
        )
        assert.deepStrictEqual(yield* decodeText(Xsd.Base64Binary, "AA=="), new Uint8Array([0]))
        assert.deepStrictEqual(yield* decodeText(Xsd.Base64Binary, "AAA="), new Uint8Array([0, 0]))
        for (const input of ["AB==", "AAB="]) {
          assert.strictEqual(yield* failure(decodeText(Xsd.Base64Binary, input)), "Expected an xs:base64Binary", input)
        }
        assert.deepStrictEqual(yield* decodeText(Xsd.HexBinary, " 0aFf "), new Uint8Array([10, 255]))
        assert.strictEqual(yield* encodeText(Xsd.HexBinary, new Uint8Array([10, 255])), "0AFF")
        assert.strictEqual(
          yield* failure(decodeText(Xsd.HexBinary, "0g")),
          "Expected an xs:hexBinary"
        )
      }))
  })

  describe("dates and times", () => {
    const decodeDate = Schema.decodeUnknownSync(Xsd.Date)
    const encodeDate = Schema.encodeSync(Xsd.Date)
    const decodeTime = Schema.decodeUnknownSync(Xsd.Time)
    const encodeTime = Schema.encodeSync(Xsd.Time)
    const decodeDateTime = Schema.decodeUnknownSync(Xsd.DateTime)
    const encodeDateTime = Schema.encodeSync(Xsd.DateTime)

    it("round trips dates exactly", () => {
      for (
        const text of [
          "2026-11-11-08:00",
          "2026-11-12+01:00",
          "2026-11-12",
          "2026-11-12Z",
          "-0044-03-15",
          "12026-01-01+14:00"
        ]
      ) {
        assert.strictEqual(encodeDate(decodeDate(text)), text)
      }
      assert.deepStrictEqual(decodeDate("2026-11-12"), { year: 2026, month: 11, day: 12 })
      assert.deepStrictEqual(decodeDate("2026-11-12Z"), { year: 2026, month: 11, day: 12, timezoneOffset: 0 })
      assert.deepStrictEqual(decodeDate("2024-02-29"), { year: 2024, month: 2, day: 29 })
      assert.strictEqual(encodeDate(decodeDate("2026-11-12+00:00")), "2026-11-12Z")
      assert.strictEqual(encodeDate({ year: 7, month: 1, day: 2, timezoneOffset: -150 }), "0007-01-02-02:30")
      for (
        const text of [
          "2026-02-29",
          "2026-13-01",
          "2026-00-01",
          "2026-1-01",
          "26-01-01",
          "2026-01-01+15:00",
          "2026-01-01+14:30",
          "2026-01-01 Z",
          "02026-01-01",
          "0000-01-01",
          "-0000-01-01"
        ]
      ) {
        assert.throws(() => decodeDate(text), /Expected an xs:date/)
      }
      assert.throws(() => encodeDate({ year: 2026, month: 2, day: 30 }), /Expected a day that exists in its month/)
      assert.throws(() => encodeDate({ year: 2026, month: 1, day: 1, timezoneOffset: 900 }), /timezone offset/)
      assert.throws(() => encodeDate({ year: 0, month: 1, day: 1 }), /Expected a year other than 0/)
      assert.strictEqual(encodeDate(decodeDate("-0001-01-01")), "-0001-01-01")
    })

    it("round trips times and date-times", () => {
      for (const text of ["08:30:00", "08:30:00.5-08:00", "23:59:59.999Z", "24:00:00"]) {
        assert.strictEqual(encodeTime(decodeTime(text)), text)
      }
      assert.deepStrictEqual(decodeTime("08:30:05.25+01:00"), { hour: 8, minute: 30, second: 5.25, timezoneOffset: 60 })
      assert.strictEqual(encodeTime(decodeTime("08:30:00.000")), "08:30:00")
      for (const text of ["24:00:01", "08:60:00", "08:30:60", "8:30:00", "08:30"]) {
        assert.throws(() => decodeTime(text), /Expected an xs:time/)
      }
      for (const text of ["2026-11-11T08:30:00-08:00", "2026-11-11T08:30:00", "2026-11-11T08:30:00.123Z"]) {
        assert.strictEqual(encodeDateTime(decodeDateTime(text)), text)
      }
      assert.deepStrictEqual(decodeDateTime("2026-11-11T08:30:00.000-08:00"), {
        year: 2026,
        month: 11,
        day: 11,
        hour: 8,
        minute: 30,
        second: 0,
        timezoneOffset: -480
      })
      assert.throws(() => decodeDateTime("2026-11-11"), /Expected an xs:dateTime/)
      assert.throws(() => decodeDateTime("2026-02-30T00:00:00"), /Expected an xs:dateTime/)
    })

    it("converts to and from Effect DateTime", () => {
      const zoned = Xsd.toDateTime(decodeDateTime("2026-11-11T08:30:00.125-08:00"))
      assert.isTrue(Option.isSome(zoned))
      if (Option.isSome(zoned)) {
        assert.strictEqual(DateTime.formatIsoZoned(zoned.value), "2026-11-11T08:30:00.125-08:00")
        assert.strictEqual(DateTime.formatIso(zoned.value), "2026-11-11T16:30:00.125Z")
      }
      const date = Xsd.toDateTime(decodeDate("2026-11-12+01:00"))
      assert.strictEqual(Option.map(date, DateTime.formatIso).pipe(Option.getOrThrow), "2026-11-11T23:00:00.000Z")
      assert.isTrue(Option.isNone(Xsd.toDateTime(decodeDate("2026-11-12"))))
      assert.isTrue(Option.isNone(Xsd.toDateTime(decodeDateTime("2026-11-12T00:00:00"))))
      assert.strictEqual(
        Option.map(Xsd.toDateTime({ year: 50, month: 1, day: 1, timezoneOffset: 0 }), DateTime.formatIso).pipe(
          Option.getOrThrow
        ),
        "0050-01-01T00:00:00.000Z"
      )

      const instant = DateTime.makeZonedUnsafe("2026-11-11T16:30:00.125Z", { timeZone: -8 * 60 * 60 * 1000 })
      assert.deepStrictEqual(Xsd.fromDateTime(instant), {
        year: 2026,
        month: 11,
        day: 11,
        hour: 8,
        minute: 30,
        second: 0.125,
        timezoneOffset: -480
      })
      assert.strictEqual(encodeDateTime(Xsd.fromDateTime(instant)), "2026-11-11T08:30:00.125-08:00")
      assert.strictEqual(
        encodeDateTime(Xsd.fromDateTime(DateTime.makeUnsafe("2026-11-11T16:30:00Z"))),
        "2026-11-11T16:30:00Z"
      )
      assert.strictEqual(encodeDate(Xsd.dateFromDateTime(instant)), "2026-11-11-08:00")
    })
  })
})
