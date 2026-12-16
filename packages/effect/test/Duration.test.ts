import { describe, it } from "@effect/vitest"
import { Duration, Equal, Hash, HashSet, Option, pipe } from "effect"
import { Assert } from "effect/testing"

// Equal durations can use different units. Check the stored representation too.
const assertSomeDuration = Assert.helper((actual: Option.Option<Duration.Duration>, expected: Duration.Duration) => {
  Assert.isSome(actual)
  Assert.equals(actual.value.value, expected.value)
})

describe("Duration", () => {
  it("fromInputUnsafe", () => {
    const millis100 = Duration.millis(100)
    Assert.isTrue(Duration.fromInputUnsafe(millis100) === millis100)

    Assert.equals(Duration.fromInputUnsafe(100).value, millis100.value)

    Assert.equals(Duration.fromInputUnsafe(10n).value, Duration.nanos(10n).value)

    Assert.equals(Duration.fromInputUnsafe("1 nano").value, Duration.nanos(1n).value)
    Assert.equals(Duration.fromInputUnsafe("10 nanos").value, Duration.nanos(10n).value)
    Assert.equals(Duration.fromInputUnsafe("1.5 nanos").value, Duration.nanos(2n).value)
    Assert.equals(Duration.fromInputUnsafe("-1.5 nanos").value, Duration.nanos(-2n).value)
    Assert.equals(
      Duration.fromInputUnsafe("9007199254740993.1 nanos").value,
      Duration.nanos(9_007_199_254_740_993n).value
    )
    Assert.equals(
      Duration.fromInputUnsafe("-9007199254740993.5 nanos").value,
      Duration.nanos(-9_007_199_254_740_994n).value
    )
    Assert.equals(Duration.fromInputUnsafe("1 micro").value, Duration.micros(1n).value)
    Assert.equals(Duration.fromInputUnsafe("10 micros").value, Duration.micros(10n).value)
    Assert.equals(Duration.fromInputUnsafe("1.5 micros").value, Duration.nanos(1500n).value)
    Assert.equals(Duration.fromInputUnsafe("-1.5 micros").value, Duration.nanos(-1500n).value)
    Assert.equals(
      Duration.fromInputUnsafe("9007199254740993.1 micros").value,
      Duration.nanos(9_007_199_254_740_993_100n).value
    )
    Assert.equals(
      Duration.fromInputUnsafe("-9007199254740993.0005 micros").value,
      Duration.nanos(-9_007_199_254_740_993_001n).value
    )
    Assert.equals(Duration.fromInputUnsafe("1 milli").value, Duration.millis(1).value)
    Assert.equals(Duration.fromInputUnsafe("10 millis").value, Duration.millis(10).value)
    Assert.equals(Duration.fromInputUnsafe("1 second").value, Duration.seconds(1).value)
    Assert.equals(Duration.fromInputUnsafe("10 seconds").value, Duration.seconds(10).value)
    Assert.equals(Duration.fromInputUnsafe("1 minute").value, Duration.minutes(1).value)
    Assert.equals(Duration.fromInputUnsafe("10 minutes").value, Duration.minutes(10).value)
    Assert.equals(Duration.fromInputUnsafe("1 hour").value, Duration.hours(1).value)
    Assert.equals(Duration.fromInputUnsafe("10 hours").value, Duration.hours(10).value)
    Assert.equals(Duration.fromInputUnsafe("1 day").value, Duration.days(1).value)
    Assert.equals(Duration.fromInputUnsafe("10 days").value, Duration.days(10).value)
    Assert.equals(Duration.fromInputUnsafe("1 week").value, Duration.weeks(1).value)
    Assert.equals(Duration.fromInputUnsafe("10 weeks").value, Duration.weeks(10).value)

    Assert.equals(Duration.fromInputUnsafe("1.5 seconds").value, Duration.seconds(1.5).value)
    Assert.equals(Duration.fromInputUnsafe("-1.5 seconds").value, Duration.seconds(-1.5).value)
    Assert.equals(Duration.fromInputUnsafe("Infinity").value, Duration.infinity.value)
    Assert.equals(Duration.fromInputUnsafe("-Infinity").value, Duration.negativeInfinity.value)

    Assert.equals(Duration.fromInputUnsafe([500, 123456789]).value, Duration.nanos(500123456789n).value)
    Assert.equals(Duration.fromInputUnsafe([-500, 123456789]).value, Duration.nanos(-500000000000n + 123456789n).value)
    Assert.equals(Duration.fromInputUnsafe([0, 1.5]).value, Duration.nanos(2n).value)
    Assert.equals(Duration.fromInputUnsafe([0, -1.5]).value, Duration.nanos(-2n).value)
    Assert.equals(Duration.fromInputUnsafe([0.0000000005, 0.5]).value, Duration.nanos(1n).value)
    Assert.equals(Duration.fromInputUnsafe([Infinity, 0]).value, Duration.infinity.value)
    Assert.equals(Duration.fromInputUnsafe([-Infinity, 0]).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.fromInputUnsafe([NaN, 0]).value, Duration.zero.value)
    Assert.equals(Duration.fromInputUnsafe([0, Infinity]).value, Duration.infinity.value)
    Assert.equals(Duration.fromInputUnsafe([0, -Infinity]).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.fromInputUnsafe([0, NaN]).value, Duration.zero.value)

    // object input
    Assert.equals(Duration.fromInputUnsafe({}).value, Duration.zero.value)
    Assert.equals(Duration.fromInputUnsafe({ hours: 2 }).value, Duration.hours(2).value)
    Assert.equals(Duration.fromInputUnsafe({ weeks: 1 }).value, Duration.weeks(1).value)
    Assert.equals(Duration.fromInputUnsafe({ days: 3 }).value, Duration.days(3).value)
    Assert.equals(Duration.fromInputUnsafe({ minutes: 45 }).value, Duration.minutes(45).value)
    Assert.equals(Duration.fromInputUnsafe({ seconds: 30 }).value, Duration.seconds(30).value)
    Assert.equals(Duration.fromInputUnsafe({ milliseconds: 500 }).value, Duration.millis(500).value)
    Assert.equals(
      Duration.fromInputUnsafe({ hours: 1, minutes: 30 }).value,
      Duration.sum(Duration.hours(1), Duration.minutes(30)).value
    )
    Assert.equals(Duration.fromInputUnsafe({ hours: -1 }).value, Duration.hours(-1).value)
    Assert.equals(
      Duration.fromInputUnsafe({ seconds: 1, nanoseconds: 500 }).value,
      Duration.nanos(1_000_000_500n).value
    )
    Assert.equals(Duration.fromInputUnsafe({ microseconds: 100 }).value, Duration.micros(100n).value)
    Assert.equals(Duration.fromInputUnsafe({ microseconds: -1.5 }).value, Duration.nanos(-1500n).value)
    Assert.equals(Duration.fromInputUnsafe({ nanoseconds: 1.5 }).value, Duration.nanos(2n).value)
    Assert.equals(Duration.fromInputUnsafe({ nanoseconds: -1.5 }).value, Duration.nanos(-2n).value)
    Assert.equals(
      Duration.fromInputUnsafe({ milliseconds: 0.0000005, nanoseconds: 0.5 }).value,
      Duration.nanos(1n).value
    )
    Assert.equals(
      Duration.fromInputUnsafe({ days: 1, hours: 2, minutes: 30, seconds: 15 }).value,
      Duration.sum(
        Duration.sum(Duration.days(1), Duration.hours(2)),
        Duration.sum(Duration.minutes(30), Duration.seconds(15))
      ).value
    )
  })

  it("fromInputUnsafe preserves nanoseconds in large decimal second strings", () => {
    Assert.strictEquals(
      Duration.toNanosUnsafe(Duration.fromInputUnsafe("17280000.000000001 seconds")),
      17_280_000_000_000_001n
    )
    Assert.strictEquals(
      Duration.toNanosUnsafe(Duration.fromInputUnsafe("-17280000.000000001 seconds")),
      -17_280_000_000_000_001n
    )
  })

  it.each([1, -1])("converts large finite millisecond strings without overflow (sign %s)", (sign) => {
    const input = `${sign < 0 ? "-" : ""}1${"0".repeat(302)}1 millis` as Duration.Input
    Assert.isTrue(Duration.isFinite(Duration.fromInputUnsafe(input)))
    Assert.equals([Duration.toMillis(input), Duration.toSeconds(input)], [sign * 1e303, sign * 1e300])
  })

  it("fromInputUnsafe preserves integer nanoseconds in large tuple and object inputs", () => {
    Assert.equals(
      Duration.fromInputUnsafe([10_368_000, 123_456_789]).value,
      Duration.nanos(10_368_000_123_456_789n).value
    )
    Assert.equals(
      Duration.fromInputUnsafe({ days: 200, nanoseconds: 1 }).value,
      Duration.nanos(17_280_000_000_000_001n).value
    )
    Assert.equals(
      Duration.fromInputUnsafe({ days: 200_000_000, milliseconds: 1, nanoseconds: 1 }).value,
      Duration.nanos(17_280_000_000_000_001_000_001n).value
    )
    Assert.equals(
      Duration.fromInputUnsafe({ days: 200_000_000, milliseconds: 1 }).value,
      Duration.nanos(17_280_000_000_000_001_000_000n).value
    )
  })

  it("fromInputUnsafe normalizes infinite nanosecond totals", () => {
    Assert.equals(Duration.fromInputUnsafe([1e300, 1]).value, Duration.infinity.value)
    Assert.equals(
      Duration.fromInputUnsafe({ seconds: -Infinity, nanoseconds: 1 }).value,
      Duration.negativeInfinity.value
    )
  })

  it("fromInput", () => {
    const millis100 = Duration.millis(100)
    assertSomeDuration(Duration.fromInput(millis100), millis100)

    assertSomeDuration(Duration.fromInput(100), millis100)

    assertSomeDuration(Duration.fromInput(10n), Duration.nanos(10n))

    assertSomeDuration(Duration.fromInput("1 nano"), Duration.nanos(1n))
    assertSomeDuration(Duration.fromInput("10 nanos"), Duration.nanos(10n))
    assertSomeDuration(Duration.fromInput("1 micro"), Duration.micros(1n))
    assertSomeDuration(Duration.fromInput("10 micros"), Duration.micros(10n))
    assertSomeDuration(Duration.fromInput("1 milli"), Duration.millis(1))
    assertSomeDuration(Duration.fromInput("10 millis"), Duration.millis(10))
    assertSomeDuration(Duration.fromInput("1 second"), Duration.seconds(1))
    assertSomeDuration(Duration.fromInput("10 seconds"), Duration.seconds(10))
    assertSomeDuration(Duration.fromInput("1 minute"), Duration.minutes(1))
    assertSomeDuration(Duration.fromInput("10 minutes"), Duration.minutes(10))
    assertSomeDuration(Duration.fromInput("1 hour"), Duration.hours(1))
    assertSomeDuration(Duration.fromInput("10 hours"), Duration.hours(10))
    assertSomeDuration(Duration.fromInput("1 day"), Duration.days(1))
    assertSomeDuration(Duration.fromInput("10 days"), Duration.days(10))
    assertSomeDuration(Duration.fromInput("1 week"), Duration.weeks(1))
    assertSomeDuration(Duration.fromInput("10 weeks"), Duration.weeks(10))

    assertSomeDuration(Duration.fromInput("1.5 seconds"), Duration.seconds(1.5))
    assertSomeDuration(Duration.fromInput("-1.5 seconds"), Duration.seconds(-1.5))
    assertSomeDuration(Duration.fromInput("Infinity"), Duration.infinity)
    assertSomeDuration(Duration.fromInput("-Infinity"), Duration.negativeInfinity)

    assertSomeDuration(Duration.fromInput([500, 123456789]), Duration.nanos(500123456789n))
    assertSomeDuration(Duration.fromInput([-500, 123456789]), Duration.nanos(-500000000000n + 123456789n))
    assertSomeDuration(Duration.fromInput([Infinity, 0]), Duration.infinity)
    assertSomeDuration(Duration.fromInput([-Infinity, 0]), Duration.negativeInfinity)
    assertSomeDuration(Duration.fromInput([NaN, 0]), Duration.zero)
    assertSomeDuration(Duration.fromInput([0, Infinity]), Duration.infinity)
    assertSomeDuration(Duration.fromInput([0, -Infinity]), Duration.negativeInfinity)
    assertSomeDuration(Duration.fromInput([0, NaN]), Duration.zero)

    Assert.isNone(Duration.fromInput("invalid" as any))
  })

  it("Order", () => {
    // millis
    Assert.equals(Duration.Order(Duration.millis(1), Duration.millis(2)), -1)
    Assert.equals(Duration.Order(Duration.millis(2), Duration.millis(1)), 1)
    Assert.equals(Duration.Order(Duration.millis(2), Duration.millis(2)), 0)
    Assert.equals(Duration.Order(Duration.millis(1), Duration.nanos(2_000_000n)), -1)

    // nanos
    Assert.equals(Duration.Order(Duration.nanos(1n), Duration.nanos(2n)), -1)
    Assert.equals(Duration.Order(Duration.nanos(2n), Duration.nanos(1n)), 1)
    Assert.equals(Duration.Order(Duration.nanos(2n), Duration.nanos(2n)), 0)
    Assert.equals(Duration.Order(Duration.nanos(2_000_000n), Duration.millis(1)), 1)

    // infinity
    Assert.equals(Duration.Order(Duration.infinity, Duration.infinity), 0)
    Assert.equals(Duration.Order(Duration.infinity, Duration.millis(1)), 1)
    Assert.equals(Duration.Order(Duration.infinity, Duration.nanos(1n)), 1)
    Assert.equals(Duration.Order(Duration.millis(1), Duration.infinity), -1)
    Assert.equals(Duration.Order(Duration.nanos(1n), Duration.infinity), -1)
  })

  it("Equivalence", () => {
    // millis
    Assert.isTrue(Duration.Equivalence(Duration.millis(1), Duration.millis(1)))
    Assert.isTrue(Duration.Equivalence(Duration.millis(1), Duration.nanos(1_000_000n)))
    Assert.isFalse(Duration.Equivalence(Duration.millis(1), Duration.millis(2)))
    Assert.isFalse(Duration.Equivalence(Duration.millis(1), Duration.millis(2)))

    // nanos
    Assert.isTrue(Duration.Equivalence(Duration.nanos(1n), Duration.nanos(1n)))
    Assert.isTrue(Duration.Equivalence(Duration.nanos(1_000_000n), Duration.millis(1)))
    Assert.isFalse(Duration.Equivalence(Duration.nanos(1n), Duration.nanos(2n)))
    Assert.isFalse(Duration.Equivalence(Duration.nanos(1n), Duration.nanos(2n)))

    // infinity
    Assert.isTrue(Duration.Equivalence(Duration.infinity, Duration.infinity))
    Assert.isFalse(Duration.Equivalence(Duration.infinity, Duration.millis(1)))
    Assert.isFalse(Duration.Equivalence(Duration.infinity, Duration.nanos(1n)))
    Assert.isFalse(Duration.Equivalence(Duration.millis(1), Duration.infinity))
    Assert.isFalse(Duration.Equivalence(Duration.nanos(1n), Duration.infinity))
  })

  it("max", () => {
    Assert.equals(Duration.max(Duration.millis(1), Duration.millis(2)).value, Duration.millis(2).value)
    Assert.equals(Duration.max(Duration.minutes(1), Duration.millis(2)).value, Duration.minutes(1).value)
  })

  it("min", () => {
    Assert.equals(Duration.min(Duration.millis(1), Duration.millis(2)).value, Duration.millis(1).value)
    Assert.equals(Duration.min(Duration.minutes(1), Duration.millis(2)).value, Duration.millis(2).value)
  })

  it("clamp", () => {
    Assert.equals(
      Duration.clamp(Duration.millis(1), {
        minimum: Duration.millis(2),
        maximum: Duration.millis(3)
      }).value,
      Duration.millis(2).value
    )
    Assert.equals(
      Duration.clamp(Duration.minutes(1.5), {
        minimum: Duration.minutes(1),
        maximum: Duration.minutes(2)
      }).value,
      Duration.minutes(1.5).value
    )
  })

  it("equals", () => {
    Assert.isTrue(pipe(Duration.hours(1), Duration.equals(Duration.minutes(60))))
  })

  it("Hash.symbol agrees with equals across Millis/Nanos representations", () => {
    const millisTagged = Duration.seconds(5)
    const nanosTagged = Duration.nanos(5_000_000_000n)

    Assert.isTrue(Duration.equals(millisTagged, nanosTagged))
    Assert.isTrue(Equal.equals(millisTagged, nanosTagged))
    Assert.strictEquals(Hash.hash(millisTagged), Hash.hash(nanosTagged))
    Assert.strictEquals(Hash.hash(Duration.millis(-5000)), Hash.hash(Duration.nanos(-5_000_000_000n)))
    Assert.strictEquals(Hash.hash(Duration.infinity), Hash.hash(Duration.infinity))
    Assert.isFalse(Equal.equals(Duration.infinity, Duration.negativeInfinity))

    Assert.isTrue(HashSet.has(HashSet.make(millisTagged), nanosTagged))
    Assert.isTrue(Equal.equals(Duration.millis(2 ** 1023), Duration.nanos(1_000_000n << 1023n)))
  })

  it("Hash.symbol handles finite millis too large to convert to nanos", () => {
    const duration = Duration.millis(1e303)

    Assert.isTrue(Equal.equals(duration, Duration.millis(1e303)))
    Assert.isTrue(HashSet.has(HashSet.make(duration), Duration.millis(1e303)))
  })

  it("between", () => {
    Assert.isTrue(Duration.between(Duration.hours(1), {
      minimum: Duration.minutes(59),
      maximum: Duration.minutes(61)
    }))
    Assert.isTrue(
      Duration.between(Duration.minutes(1), {
        minimum: Duration.seconds(59),
        maximum: Duration.seconds(61)
      })
    )
  })

  it("divide", () => {
    // millis
    assertSomeDuration(Duration.divide(Duration.minutes(1), 2), Duration.seconds(30))
    assertSomeDuration(Duration.divide(Duration.seconds(1), 3), Duration.nanos(333333333n))
    assertSomeDuration(Duration.divide(Duration.zero, 2), Duration.zero)
    assertSomeDuration(Duration.divide(Duration.minutes(1), 0.5), Duration.minutes(2))
    assertSomeDuration(Duration.divide(Duration.minutes(1), 1.5), Duration.seconds(40))

    // nanos
    assertSomeDuration(Duration.divide(Duration.nanos(2n), 2), Duration.nanos(1n))
    assertSomeDuration(Duration.divide(Duration.nanos(1n), 3), Duration.zero)
    Assert.isNone(Duration.divide(Duration.nanos(1n), 0.5))
    Assert.isNone(Duration.divide(Duration.nanos(1n), 1.5))

    // infinity
    assertSomeDuration(Duration.divide(Duration.infinity, 2), Duration.infinity)
    assertSomeDuration(Duration.divide(Duration.infinity, -2), Duration.negativeInfinity)
    assertSomeDuration(Duration.divide(Duration.negativeInfinity, -2), Duration.infinity)

    // divide by zero
    Assert.isNone(Duration.divide(Duration.minutes(1), 0))
    Assert.isNone(Duration.divide(Duration.minutes(1), -0))
    Assert.isNone(Duration.divide(Duration.nanos(1n), 0))
    Assert.isNone(Duration.divide(Duration.nanos(1n), -0))

    // bad by
    Assert.isNone(Duration.divide(Duration.minutes(1), NaN))
    Assert.isNone(Duration.divide(Duration.nanos(1n), NaN))
    Assert.isNone(Duration.divide(Duration.infinity, NaN))

    Assert.isNone(Duration.divide(Duration.minutes(1), Infinity))
    Assert.isNone(Duration.divide(Duration.nanos(1n), Infinity))
    Assert.isNone(Duration.divide(Duration.infinity, Infinity))

    Assert.isNone(Duration.divide(Duration.minutes(1), -Infinity))
    Assert.isNone(Duration.divide(Duration.nanos(1n), -Infinity))
    Assert.isNone(Duration.divide(Duration.infinity, -Infinity))
  })

  it("divideUnsafe", () => {
    // millis
    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), 2).value, Duration.seconds(30).value)
    Assert.equals(Duration.divideUnsafe(Duration.seconds(1), 3).value, Duration.nanos(333333333n).value)
    Assert.equals(Duration.divideUnsafe(Duration.zero, 2).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), 0.5).value, Duration.minutes(2).value)
    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), 1.5).value, Duration.seconds(40).value)

    // nanos
    Assert.equals(Duration.divideUnsafe(Duration.nanos(2n), 2).value, Duration.nanos(1n).value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), 3).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), 0.5).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), 1.5).value, Duration.zero.value)

    // infinity
    Assert.equals(Duration.divideUnsafe(Duration.infinity, 2).value, Duration.infinity.value)

    // divide by zero (IEEE 754 sign rules)
    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), 0).value, Duration.infinity.value)
    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), -0).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), 0).value, Duration.infinity.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), -0).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(-1n), 0).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(-1n), -0).value, Duration.infinity.value)
    Assert.equals(Duration.divideUnsafe(Duration.zero, 0).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.zero, -0).value, Duration.zero.value)

    // bad by
    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), NaN).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), NaN).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.infinity, NaN).value, Duration.zero.value)

    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), Infinity).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), Infinity).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.infinity, Infinity).value, Duration.zero.value)

    Assert.equals(Duration.divideUnsafe(Duration.minutes(1), -Infinity).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.nanos(1n), -Infinity).value, Duration.zero.value)
    Assert.equals(Duration.divideUnsafe(Duration.infinity, -Infinity).value, Duration.zero.value)
  })

  it("times", () => {
    Assert.equals(Duration.times(Duration.seconds(1), 60).value, Duration.minutes(1).value)
    Assert.equals(Duration.times(Duration.nanos(2n), 10).value, Duration.nanos(20n).value)
    Assert.equals(Duration.times(Duration.nanos(3n), 1.5).value, Duration.nanos(5n).value)
    Assert.equals(
      Duration.times(Duration.nanos(5_000_000n), 0.0000003),
      Duration.times(Duration.millis(5), 0.0000003)
    )
    Assert.equals(Duration.times(Duration.nanos(3n), -0.5).value, Duration.nanos(-2n).value)
    Assert.equals(Duration.times(Duration.nanos(9007199254740993n), 0.5).value, Duration.nanos(4503599627370497n).value)
    Assert.equals(
      Duration.times(Duration.nanos(9007199254740991n), 1.5).value,
      Duration.nanos(13510798882111487n).value
    )
    Assert.equals(Duration.times(Duration.nanos(3002399751580334n), 1.5).value, Duration.nanos(4503599627370501n).value)
    Assert.equals(Duration.times(Duration.nanos(10n ** 400n), 0.5).value, Duration.nanos(10n ** 400n / 2n).value)
    Assert.equals(Duration.times(Duration.nanos(1n), Infinity).value, Duration.infinity.value)
    Assert.equals(Duration.times(Duration.nanos(1n), NaN).value, Duration.zero.value)
    Assert.equals(Duration.times(Duration.infinity, 60).value, Duration.infinity.value)
  })

  it("sum", () => {
    // millis
    Assert.equals(Duration.sum(Duration.seconds(30), Duration.seconds(30)).value, Duration.minutes(1).value)

    // nanos
    Assert.equals(Duration.sum(Duration.nanos(30n), Duration.nanos(30n)).value, Duration.nanos(60n).value)

    // infinity
    Assert.equals(Duration.sum(Duration.infinity, Duration.seconds(30)).value, Duration.infinity.value)
    Assert.equals(Duration.sum(Duration.seconds(30), Duration.infinity).value, Duration.infinity.value)
    Assert.equals(Duration.sum(Duration.infinity, Duration.nanos(1n)).value, Duration.infinity.value)
    Assert.equals(Duration.sum(Duration.nanos(1n), Duration.infinity).value, Duration.infinity.value)
    Assert.equals(Duration.sum(Duration.infinity, Duration.infinity).value, Duration.infinity.value)
  })

  it("subtract", () => {
    // millis
    Assert.equals(Duration.subtract(Duration.seconds(30), Duration.seconds(10)).value, Duration.seconds(20).value)
    Assert.equals(Duration.subtract(Duration.seconds(30), Duration.seconds(30)).value, Duration.zero.value)
    Assert.equals(Duration.subtract(Duration.seconds(30), Duration.seconds(40)).value, Duration.seconds(-10).value)

    // nanos
    Assert.equals(Duration.subtract(Duration.nanos(30n), Duration.nanos(10n)).value, Duration.nanos(20n).value)
    Assert.equals(Duration.subtract(Duration.nanos(30n), Duration.nanos(30n)).value, Duration.zero.value)
    Assert.equals(Duration.subtract(Duration.nanos(30n), Duration.nanos(40n)).value, Duration.nanos(-10n).value)

    // infinity
    Assert.equals(Duration.subtract(Duration.infinity, Duration.seconds(30)).value, Duration.infinity.value)
    Assert.equals(Duration.subtract(Duration.infinity, Duration.nanos(30n)).value, Duration.infinity.value)
    Assert.equals(Duration.subtract(Duration.seconds(30), Duration.infinity).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.subtract(Duration.nanos(30n), Duration.infinity).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.subtract(Duration.infinity, Duration.infinity).value, Duration.zero.value)

    // negativeInfinity
    Assert.equals(Duration.subtract(Duration.infinity, Duration.negativeInfinity).value, Duration.infinity.value)
    Assert.equals(
      Duration.subtract(Duration.negativeInfinity, Duration.infinity).value,
      Duration.negativeInfinity.value
    )
    Assert.equals(Duration.subtract(Duration.negativeInfinity, Duration.negativeInfinity).value, Duration.zero.value)
    Assert.equals(
      Duration.subtract(Duration.negativeInfinity, Duration.seconds(5)).value,
      Duration.negativeInfinity.value
    )
    Assert.equals(Duration.subtract(Duration.seconds(5), Duration.negativeInfinity).value, Duration.infinity.value)
  })

  it("isGreaterThan", () => {
    Assert.isTrue(pipe(Duration.seconds(30), Duration.isGreaterThan(Duration.seconds(20))))
    Assert.isFalse(pipe(Duration.seconds(30), Duration.isGreaterThan(Duration.seconds(30))))
    Assert.isFalse(pipe(Duration.seconds(30), Duration.isGreaterThan(Duration.seconds(60))))

    Assert.isTrue(pipe(Duration.nanos(30n), Duration.isGreaterThan(Duration.nanos(20n))))
    Assert.isFalse(pipe(Duration.nanos(30n), Duration.isGreaterThan(Duration.nanos(30n))))
    Assert.isFalse(pipe(Duration.nanos(30n), Duration.isGreaterThan(Duration.nanos(60n))))

    Assert.isTrue(pipe(Duration.millis(1), Duration.isGreaterThan(Duration.nanos(1n))))

    Assert.isTrue(pipe(Duration.infinity, Duration.isGreaterThan(Duration.seconds(20))))
    Assert.isFalse(pipe(Duration.seconds(-Infinity), Duration.isGreaterThan(Duration.infinity)))
    Assert.isFalse(pipe(Duration.nanos(1n), Duration.isGreaterThan(Duration.infinity)))
  })

  it("isGreaterThanOrEqualTo", () => {
    Assert.isTrue(pipe(Duration.seconds(30), Duration.isGreaterThanOrEqualTo(Duration.seconds(20))))
    Assert.isTrue(pipe(Duration.seconds(30), Duration.isGreaterThanOrEqualTo(Duration.seconds(30))))
    Assert.isFalse(pipe(Duration.seconds(30), Duration.isGreaterThanOrEqualTo(Duration.seconds(60))))

    Assert.isTrue(pipe(Duration.nanos(30n), Duration.isGreaterThanOrEqualTo(Duration.nanos(20n))))
    Assert.isTrue(pipe(Duration.nanos(30n), Duration.isGreaterThanOrEqualTo(Duration.nanos(30n))))
    Assert.isFalse(pipe(Duration.nanos(30n), Duration.isGreaterThanOrEqualTo(Duration.nanos(60n))))
  })

  it("isLessThan", () => {
    Assert.isTrue(pipe(Duration.seconds(20), Duration.isLessThan(Duration.seconds(30))))
    Assert.isFalse(pipe(Duration.seconds(30), Duration.isLessThan(Duration.seconds(30))))
    Assert.isFalse(pipe(Duration.seconds(60), Duration.isLessThan(Duration.seconds(30))))

    Assert.isTrue(pipe(Duration.nanos(20n), Duration.isLessThan(Duration.nanos(30n))))
    Assert.isFalse(pipe(Duration.nanos(30n), Duration.isLessThan(Duration.nanos(30n))))
    Assert.isFalse(pipe(Duration.nanos(60n), Duration.isLessThan(Duration.nanos(30n))))

    Assert.isTrue(pipe(Duration.nanos(1n), Duration.isLessThan(Duration.millis(1))))
  })

  it("isLessThanOrEqualTo", () => {
    Assert.isTrue(pipe(Duration.seconds(20), Duration.isLessThanOrEqualTo(Duration.seconds(30))))
    Assert.isTrue(pipe(Duration.seconds(30), Duration.isLessThanOrEqualTo(Duration.seconds(30))))
    Assert.isFalse(pipe(Duration.seconds(60), Duration.isLessThanOrEqualTo(Duration.seconds(30))))

    Assert.isTrue(pipe(Duration.nanos(20n), Duration.isLessThanOrEqualTo(Duration.nanos(30n))))
    Assert.isTrue(pipe(Duration.nanos(30n), Duration.isLessThanOrEqualTo(Duration.nanos(30n))))
    Assert.isFalse(pipe(Duration.nanos(60n), Duration.isLessThanOrEqualTo(Duration.nanos(30n))))
  })

  it("toString()", () => {
    Assert.strictEquals(String(Duration.infinity), `Infinity`)
    Assert.strictEquals(String(Duration.nanos(10n)), `10 nanos`)
    Assert.strictEquals(String(Duration.millis(2)), `2 millis`)
    Assert.strictEquals(String(Duration.millis(2.125)), `2125000 nanos`)
    Assert.strictEquals(String(Duration.seconds(2)), `2000 millis`)
    Assert.strictEquals(String(Duration.seconds(2.5)), `2500 millis`)
  })

  it("format", () => {
    Assert.strictEquals(Duration.format(Duration.infinity), `Infinity`)
    Assert.strictEquals(Duration.format(Duration.minutes(5)), `5m`)
    Assert.strictEquals(Duration.format(Duration.minutes(5.325)), `5m 19s 500ms`)
    Assert.strictEquals(Duration.format(Duration.hours(3)), `3h`)
    Assert.strictEquals(Duration.format(Duration.hours(3.11125)), `3h 6m 40s 500ms`)
    Assert.strictEquals(Duration.format(Duration.days(2)), `2d`)
    Assert.strictEquals(Duration.format(Duration.days(2.25)), `2d 6h`)
    Assert.strictEquals(Duration.format(Duration.weeks(1)), `7d`)
    Assert.strictEquals(Duration.format(Duration.zero), `0`)
  })

  describe("ISO 8601", () => {
    it("formatIso", () => {
      Assert.some(Duration.formatIso(Duration.zero), "PT0S")
      Assert.some(Duration.formatIso(Duration.millis(-0)), "PT0S")
      Assert.some(Duration.formatIso(Duration.weeks(1)), "P7D")
      Assert.some(Duration.formatIso(Duration.hours(26)), "P1DT2H")
      Assert.some(Duration.formatIso(Duration.minutes(90)), "PT1H30M")
      Assert.some(Duration.formatIso(Duration.millis(1500)), "PT1.5S")
      Assert.some(Duration.formatIso(Duration.millis(86_400_001)), "P1DT0.001S")
      Assert.some(Duration.formatIso(Duration.nanos(1n)), "PT0.000000001S")
      Assert.some(Duration.formatIso(Duration.millis(-93_784_500)), "-P1DT2H3M4.5S")
      Assert.isNone(Duration.formatIso(Duration.infinity))
      Assert.isNone(Duration.formatIso(Duration.negativeInfinity))
    })

    it("fromIso", () => {
      const valid: ReadonlyArray<readonly [string, Duration.Duration]> = [
        ["PT0S", Duration.zero],
        ["P0D", Duration.zero],
        ["-PT0S", Duration.zero],
        ["+P1D", Duration.days(1)],
        ["-P1D", Duration.days(-1)],
        ["P1W2D", Duration.days(9)],
        ["PT1.5H", Duration.minutes(90)],
        ["PT1H0.5M", Duration.seconds(3630)],
        ["PT1,5S", Duration.millis(1500)],
        ["PT1.123456789S", Duration.nanos(1_123_456_789n)],
        ["-P1DT2H3M4.5S", Duration.millis(-93_784_500)],
        ["P400D", Duration.days(400)]
      ]
      for (const [input, expected] of valid) {
        const result = Duration.fromIso(input)
        Assert.isTrue(Option.isSome(result) && Duration.equals(result.value, expected), input)
      }
      const invalid = [
        "",
        "P",
        "PT",
        "-P",
        "P1DT",
        "P1.5D",
        "P1.5W",
        "PT1.5H1M",
        "PT.5S",
        "PT1.S",
        "PT1.1234567891S",
        "P1D1W",
        "PT1S1M",
        "P-1D",
        " P1D",
        "pt1s",
        "P1Y",
        "P1M",
        "P1MT1H",
        "-P1M"
      ]
      for (const input of invalid) {
        Assert.isNone(Duration.fromIso(input))
      }
      assertSomeDuration(Duration.fromIso("PT1.5S"), Duration.millis(1500))
      assertSomeDuration(Duration.fromIso("PT0.000000001S"), Duration.nanos(1n))
      assertSomeDuration(Duration.fromIso("PT9007199254740.993S"), Duration.nanos(9_007_199_254_740_993_000_000n))
    })

    it("formatIso / fromIso round trip", () => {
      const durations = [
        Duration.nanos(1n),
        Duration.millis(0.5),
        Duration.minutes(90),
        Duration.days(400),
        Duration.millis(-1500),
        Duration.nanos(123_456_789_012_345_678n)
      ]
      for (const duration of durations) {
        const result = Duration.formatIso(duration).pipe(Option.flatMap(Duration.fromIso))
        Assert.isTrue(Option.isSome(result) && Duration.equals(result.value, duration), String(duration))
      }
    })
  })

  it("parts", () => {
    Assert.equals(Duration.parts(Duration.infinity), {
      days: Infinity,
      hours: Infinity,
      minutes: Infinity,
      seconds: Infinity,
      millis: Infinity,
      nanos: Infinity
    })

    Assert.equals(Duration.parts(Duration.minutes(5.325)), {
      days: 0,
      hours: 0,
      minutes: 5,
      seconds: 19,
      millis: 500,
      nanos: 0
    })

    Assert.equals(Duration.parts(Duration.minutes(3.11125)), {
      days: 0,
      hours: 0,
      minutes: 3,
      seconds: 6,
      millis: 675,
      nanos: 0
    })
  })

  it("toJSON", () => {
    Assert.equals(Duration.seconds(2).toJSON(), { _id: "Duration", _tag: "Millis", millis: 2000 })
    Assert.equals(Duration.nanos(5n).toJSON(), { _id: "Duration", _tag: "Nanos", nanos: "5" })
    Assert.equals(Duration.millis(1.5).toJSON(), { _id: "Duration", _tag: "Nanos", nanos: "1500000" })
    Assert.equals(Duration.infinity.toJSON(), { _id: "Duration", _tag: "Infinity" })
  })

  it(`inspect`, () => {
    if (typeof window === "undefined") {
      // oxlint-disable-next-line @typescript-eslint/no-require-imports
      const { inspect } = require("node:util")
      Assert.equals(inspect(Duration.millis(1000)), inspect({ _id: "Duration", _tag: "Millis", millis: 1000 }))
    }
  })

  it(".pipe()", () => {
    Assert.equals(Duration.seconds(1).pipe(Duration.sum(Duration.seconds(1))).value, Duration.seconds(2).value)
  })

  it("isDuration", () => {
    Assert.isTrue(Duration.isDuration(Duration.millis(100)))
    Assert.isFalse(Duration.isDuration(null))
  })

  it("zero", () => {
    Assert.equals(Duration.sum(Duration.seconds(1), Duration.zero).value, Duration.seconds(1).value)
  })

  it("weeks", () => {
    Assert.isTrue(Equal.equals(Duration.weeks(1), Duration.days(7)))
    Assert.isFalse(Equal.equals(Duration.weeks(1), Duration.days(1)))
  })

  it("toMicros", () => {
    Assert.strictEquals(Duration.millis(1).pipe(Duration.toMicros), 1000)
    Assert.strictEquals(Duration.nanos(1n).pipe(Duration.toMicros), 0.001)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toMicros), Infinity)
  })

  it("toMillis", () => {
    Assert.strictEquals(Duration.millis(1).pipe(Duration.toMillis), 1)
    Assert.strictEquals(Duration.nanos(1n).pipe(Duration.toMillis), 0.000001)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toMillis), Infinity)
  })

  it("toSeconds", () => {
    Assert.strictEquals(Duration.millis(1).pipe(Duration.toSeconds), 0.001)
    Assert.strictEquals(Duration.nanos(1n).pipe(Duration.toSeconds), 1e-9)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toSeconds), Infinity)
  })

  it("toNanos", () => {
    Assert.some(Duration.nanos(1n).pipe(Duration.toNanos), 1n)
    Assert.isNone(Duration.infinity.pipe(Duration.toNanos))
    Assert.isNone(Duration.negativeInfinity.pipe(Duration.toNanos))
    Assert.some(Duration.millis(1.0005).pipe(Duration.toNanos), 1_000_500n)
    Assert.some(Duration.millis(100).pipe(Duration.toNanos), 100_000_000n)
  })

  it("toNanosUnsafe", () => {
    Assert.strictEquals(Duration.nanos(1n).pipe(Duration.toNanosUnsafe), 1n)
    Assert.throws(() => Duration.infinity.pipe(Duration.toNanosUnsafe))
    Assert.strictEquals(Duration.millis(1.0005).pipe(Duration.toNanosUnsafe), 1_000_500n)
    Assert.strictEquals(Duration.millis(0.0000015).pipe(Duration.toNanosUnsafe), 2n)
    Assert.strictEquals(Duration.millis(-0.0000015).pipe(Duration.toNanosUnsafe), -2n)
    Assert.strictEquals(Duration.millis(100).pipe(Duration.toNanosUnsafe), 100_000_000n)
    Assert.strictEquals(Duration.millis(2 ** 1023).pipe(Duration.toNanosUnsafe), 1_000_000n << 1023n)
    Assert.strictEquals(Duration.millis(1_760_450_000_123).pipe(Duration.toNanosUnsafe), 1_760_450_000_123_000_000n)
  })

  it("toHrTime", () => {
    Assert.equals(Duration.millis(1).pipe(Duration.toHrTime), [0, 1_000_000])
    Assert.equals(Duration.nanos(1n).pipe(Duration.toHrTime), [0, 1])
    Assert.equals(Duration.nanos(1_000_000_001n).pipe(Duration.toHrTime), [1, 1])
    Assert.equals(Duration.millis(1001).pipe(Duration.toHrTime), [1, 1_000_000])
    Assert.equals(Duration.infinity.pipe(Duration.toHrTime), [Infinity, 0])
  })

  it("negative values", () => {
    // negative constructors produce negative durations
    Assert.isTrue(Duration.isNegative(Duration.millis(-1)))
    Assert.isTrue(Duration.isNegative(Duration.nanos(-1n)))
    Assert.strictEquals(Duration.toMillis(Duration.millis(-1)), -1)
    Assert.strictEquals(Duration.toNanosUnsafe(Duration.nanos(-1n)), -1n)

    // isNegative / isPositive
    Assert.isTrue(Duration.isNegative(Duration.seconds(-5)))
    Assert.isFalse(Duration.isNegative(Duration.zero))
    Assert.isFalse(Duration.isNegative(Duration.seconds(5)))
    Assert.isFalse(Duration.isNegative(Duration.infinity))
    Assert.isTrue(Duration.isNegative(Duration.negativeInfinity))

    Assert.isTrue(Duration.isPositive(Duration.seconds(5)))
    Assert.isFalse(Duration.isPositive(Duration.zero))
    Assert.isFalse(Duration.isPositive(Duration.seconds(-5)))
    Assert.isTrue(Duration.isPositive(Duration.infinity))
    Assert.isFalse(Duration.isPositive(Duration.negativeInfinity))

    // abs
    Assert.equals(Duration.abs(Duration.seconds(-5)).value, Duration.seconds(5).value)
    Assert.equals(Duration.abs(Duration.seconds(5)).value, Duration.seconds(5).value)
    Assert.equals(Duration.abs(Duration.zero).value, Duration.zero.value)
    Assert.equals(Duration.abs(Duration.negativeInfinity).value, Duration.infinity.value)
    Assert.equals(Duration.abs(Duration.infinity).value, Duration.infinity.value)

    // negate
    Assert.equals(Duration.negate(Duration.seconds(5)).value, Duration.seconds(-5).value)
    Assert.equals(Duration.negate(Duration.seconds(-5)).value, Duration.seconds(5).value)
    Assert.equals(Duration.negate(Duration.zero).value, Duration.zero.value)
    Assert.equals(Duration.negate(Duration.infinity).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.negate(Duration.negativeInfinity).value, Duration.infinity.value)

    // negativeInfinity
    Assert.isFalse(Duration.isFinite(Duration.negativeInfinity))
    Assert.isFalse(Duration.isZero(Duration.negativeInfinity))
    Assert.strictEquals(Duration.toMillis(Duration.negativeInfinity), -Infinity)
    Assert.strictEquals(Duration.toSeconds(Duration.negativeInfinity), -Infinity)
    Assert.equals(Duration.toHrTime(Duration.negativeInfinity), [-Infinity, 0])

    // format
    Assert.strictEquals(Duration.format(Duration.seconds(-5)), "-5s")
    Assert.strictEquals(Duration.format(Duration.negativeInfinity), "-Infinity")

    // Order with negatives
    Assert.equals(Duration.Order(Duration.negativeInfinity, Duration.negativeInfinity), 0)
    Assert.equals(Duration.Order(Duration.negativeInfinity, Duration.seconds(-5)), -1)
    Assert.equals(Duration.Order(Duration.seconds(-5), Duration.negativeInfinity), 1)
    Assert.equals(Duration.Order(Duration.negativeInfinity, Duration.infinity), -1)
    Assert.equals(Duration.Order(Duration.infinity, Duration.negativeInfinity), 1)
    Assert.equals(Duration.Order(Duration.seconds(-5), Duration.seconds(-3)), -1)
    Assert.equals(Duration.Order(Duration.seconds(-3), Duration.seconds(-5)), 1)

    // Equivalence with negatives
    Assert.isTrue(Duration.Equivalence(Duration.negativeInfinity, Duration.negativeInfinity))
    Assert.isFalse(Duration.Equivalence(Duration.negativeInfinity, Duration.infinity))

    // sum with negativeInfinity
    Assert.equals(Duration.sum(Duration.infinity, Duration.negativeInfinity).value, Duration.zero.value)
    Assert.equals(Duration.sum(Duration.negativeInfinity, Duration.infinity).value, Duration.zero.value)
    Assert.equals(
      Duration.sum(Duration.negativeInfinity, Duration.negativeInfinity).value,
      Duration.negativeInfinity.value
    )
    Assert.equals(Duration.sum(Duration.negativeInfinity, Duration.seconds(5)).value, Duration.negativeInfinity.value)

    // times with negatives
    Assert.equals(Duration.times(Duration.infinity, -1).value, Duration.negativeInfinity.value)
    Assert.equals(Duration.times(Duration.negativeInfinity, -1).value, Duration.infinity.value)
    Assert.equals(Duration.times(Duration.infinity, 0).value, Duration.zero.value)
    Assert.equals(Duration.times(Duration.seconds(5), -2).value, Duration.seconds(-10).value)

    // parts with negative
    Assert.equals(Duration.parts(Duration.negativeInfinity), {
      days: -Infinity,
      hours: -Infinity,
      minutes: -Infinity,
      seconds: -Infinity,
      millis: -Infinity,
      nanos: -Infinity
    })

    // toString with negatives
    Assert.strictEquals(String(Duration.negativeInfinity), "-Infinity")
    Assert.strictEquals(String(Duration.millis(-5)), "-5 millis")
    Assert.strictEquals(String(Duration.nanos(-10n)), "-10 nanos")

    // toJSON with negatives
    Assert.equals(Duration.negativeInfinity.toJSON(), { _id: "Duration", _tag: "NegativeInfinity" })
  })

  it("match", () => {
    const match = Duration.match({
      onMillis: (millis) => `millis: ${millis}`,
      onNanos: (nanos) => `nanos: ${nanos}`,
      onInfinity: () => "infinity"
    })
    Assert.strictEquals(match(Duration.millis(100)), "millis: 100")
    Assert.strictEquals(match(Duration.nanos(10n)), "nanos: 10")
    Assert.strictEquals(match(Duration.infinity), "infinity")
  })

  it("isFinite", () => {
    Assert.isTrue(Duration.isFinite(Duration.millis(100)))
    Assert.isTrue(Duration.isFinite(Duration.nanos(100n)))
    Assert.isFalse(Duration.isFinite(Duration.infinity))
  })

  it("isZero", () => {
    Assert.isTrue(Duration.isZero(Duration.zero))
    Assert.isTrue(Duration.isZero(Duration.millis(0)))
    Assert.isTrue(Duration.isZero(Duration.nanos(0n)))
    Assert.isFalse(Duration.isZero(Duration.infinity))
    Assert.isFalse(Duration.isZero(Duration.millis(1)))
    Assert.isFalse(Duration.isZero(Duration.nanos(1n)))
  })

  it("toMinutes", () => {
    Assert.strictEquals(Duration.millis(60000).pipe(Duration.toMinutes), 1)
    Assert.strictEquals(Duration.nanos(60000000000n).pipe(Duration.toMinutes), 1)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toMinutes), Infinity)
  })

  it("toHours", () => {
    Assert.strictEquals(Duration.millis(3_600_000).pipe(Duration.toHours), 1)
    Assert.strictEquals(Duration.nanos(3_600_000_000_000n).pipe(Duration.toHours), 1)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toHours), Infinity)
  })

  it("toDays", () => {
    Assert.strictEquals(Duration.millis(86_400_000).pipe(Duration.toDays), 1)
    Assert.strictEquals(Duration.nanos(86_400_000_000_000n).pipe(Duration.toDays), 1)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toDays), Infinity)
  })

  it("toWeeks", () => {
    Assert.strictEquals(Duration.millis(604_800_000).pipe(Duration.toWeeks), 1)
    Assert.strictEquals(Duration.nanos(604_800_000_000_000n).pipe(Duration.toWeeks), 1)
    Assert.strictEquals(Duration.infinity.pipe(Duration.toWeeks), Infinity)
  })

  it("ReducerSum", () => {
    Assert.equals(Duration.ReducerSum.combine(Duration.millis(1), Duration.millis(2)).value, Duration.millis(3).value)
  })

  it("CombinerMax", () => {
    Assert.equals(Duration.CombinerMax.combine(Duration.millis(1), Duration.millis(2)).value, Duration.millis(2).value)
  })

  it("CombinerMin", () => {
    Assert.equals(Duration.CombinerMin.combine(Duration.millis(1), Duration.millis(2)).value, Duration.millis(1).value)
  })
})
