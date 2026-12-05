/**
 * Schemas for XML Schema (XSD) built-in datatypes in their lexical forms, for
 * the fields of SOAP messages, and `Any` for raw elements, like `xs:any`.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as BigDecimal_ from "../BigDecimal.ts"
import * as DateTime_ from "../DateTime.ts"
import * as Effect from "../Effect.ts"
import * as Base64 from "../encoding/Base64.ts"
import * as Hex from "../encoding/Hex.ts"
import type * as Xml from "../encoding/Xml.ts"
import * as Option from "../Option.ts"
import * as Result from "../Result.ts"
import * as Schema from "../Schema.ts"
import type * as SchemaAST from "../SchemaAST.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import { anyKey, collapse, formatDouble, integerPattern, invalid, isNamespacedElement } from "./internal/xmlSchema.ts"

const bigint0 = BigInt(0)
const bigint1 = BigInt(1)
const bigint10 = BigInt(10)
const bigint2pow63 = BigInt(2) ** BigInt(63)

/**
 * Type of the `Decimal` schema.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface Decimal extends Schema.decodeTo<Schema.BigDecimal, Schema.String> {}

/**
 * Schema for `xs:decimal` values as `BigDecimal`s.
 *
 * **Details**
 *
 * Decoding accepts the XSD decimal form, such as `-1.50`, `+.5` or `10`, after
 * collapsing whitespace. Encoding writes the digits of the value with its
 * scale and without an exponent, so `100.50` encodes as it decodes.
 *
 * **Example** (Decoding a decimal with its facets)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Schema } from "effect"
 * import { Xsd } from "effect/soap"
 *
 * const Amount = Xsd.Decimal.check(Xsd.isTotalDigits(12), Xsd.isFractionDigits(2))
 *
 * BigDecimal.format(Schema.decodeSync(Amount)(" 1234.50 ")) // => "1234.5"
 * Schema.encodeSync(Amount)(BigDecimal.make(123450n, 2)) // => "1234.50"
 * ```
 *
 * @see {@link isTotalDigits} for the `totalDigits` facet
 * @see {@link isFractionDigits} for the `fractionDigits` facet
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Decimal: Decimal = Schema.String.pipe(
  Schema.decodeTo(
    Schema.BigDecimal,
    SchemaTransformation.transformEffect<BigDecimal_.BigDecimal, string>({
      decode: (input, options) => {
        const value = parseDecimal(collapse(input))
        return value === undefined ? invalid("an xs:decimal", input, options) : Effect.succeed(value)
      },
      encode: (value) => Effect.succeed(formatDecimal(value))
    })
  )
)

/**
 * Checks that a `BigDecimal` has at most the given number of digits, like the
 * XSD `totalDigits` facet.
 *
 * **Details**
 *
 * Leading zeros of the integer part and trailing zeros of the fraction do not
 * count, so `0.0012` has 4 digits and `120.0` has 3.
 *
 * @see {@link isFractionDigits} for limiting the digits after the point
 *
 * @stability experimental
 * @category validation
 * @since 4.2.1
 */
export const isTotalDigits = (
  digits: number,
  annotations?: Schema.Annotations.Filter
): SchemaAST.Filter<BigDecimal_.BigDecimal> =>
  Schema.makeFilter<BigDecimal_.BigDecimal>((value) => {
    const normalized = BigDecimal_.normalize(value)
    const magnitude = normalized.value < bigint0 ? -normalized.value : normalized.value
    const integer = normalized.scale < 0 ? magnitude * bigint10 ** BigInt(-normalized.scale) : magnitude
    return integer < bigint10 ** BigInt(digits) && Math.max(normalized.scale, 0) <= digits
  }, { expected: `a decimal with at most ${digits} digits`, ...annotations })

/**
 * Checks that a `BigDecimal` has at most the given number of digits after the
 * decimal point, like the XSD `fractionDigits` facet.
 *
 * **Details**
 *
 * Trailing zeros do not count, so `1.50` has 1 fraction digit.
 *
 * @see {@link isTotalDigits} for limiting all digits
 *
 * @stability experimental
 * @category validation
 * @since 4.2.1
 */
export const isFractionDigits = (
  digits: number,
  annotations?: Schema.Annotations.Filter
): SchemaAST.Filter<BigDecimal_.BigDecimal> =>
  Schema.makeFilter<BigDecimal_.BigDecimal>(
    (value) => BigDecimal_.normalize(value).scale <= digits,
    { expected: `a decimal with at most ${digits} fraction digits`, ...annotations }
  )

const integerTransformation = (expected: string) =>
  SchemaTransformation.transformEffect<bigint, string>({
    decode: (input, options) => {
      const value = collapse(input)
      return integerPattern.test(value) ? Effect.succeed(BigInt(value)) : invalid(expected, input, options)
    },
    encode: (value) => Effect.succeed(String(value))
  })

const intTransformation = (expected: string) =>
  SchemaTransformation.transformEffect<number, string>({
    decode: (input, options) => {
      const value = collapse(input)
      return integerPattern.test(value) ? Effect.succeed(Number(value)) : invalid(expected, input, options)
    },
    encode: (value) => Effect.succeed(String(value))
  })

/**
 * Type of the XSD integer schemas whose values are `bigint`s.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface BigIntegerFromString extends Schema.decodeTo<Schema.BigInt, Schema.String> {}

/**
 * Type of the XSD integer schemas whose values are `number`s.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface IntegerFromString extends Schema.decodeTo<Schema.Number, Schema.String> {}

/**
 * Schema for `xs:integer` values, which have no bounds, as `bigint`s.
 *
 * @see {@link Long} for 64-bit integers
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Integer: BigIntegerFromString = Schema.String.pipe(
  Schema.decodeTo(Schema.BigInt, integerTransformation("an xs:integer"))
)

/**
 * Schema for `xs:nonNegativeInteger` values as `bigint`s.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const NonNegativeInteger: BigIntegerFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(bigint0)),
    integerTransformation("an xs:nonNegativeInteger")
  )
)

/**
 * Schema for `xs:positiveInteger` values as `bigint`s.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const PositiveInteger: BigIntegerFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(bigint1)),
    integerTransformation("an xs:positiveInteger")
  )
)

/**
 * Schema for `xs:long` values, 64-bit signed integers, as `bigint`s.
 *
 * @see {@link Int} for 32-bit integers as numbers
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Long: BigIntegerFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.BigInt.check(
      Schema.isBetweenBigInt({ minimum: -bigint2pow63, maximum: bigint2pow63 - bigint1 }, {
        expected: "a 64-bit integer"
      })
    ),
    integerTransformation("an xs:long")
  )
)

/**
 * Schema for `xs:int` values, 32-bit signed integers, as numbers.
 *
 * @see {@link Long} for 64-bit integers
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Int: IntegerFromString = Schema.String.pipe(
  Schema.decodeTo(Schema.Number.check(Schema.isInt32()), intTransformation("an xs:int"))
)

/**
 * Schema for `xs:short` values, 16-bit signed integers, as numbers.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Short: IntegerFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: -32768, maximum: 32767 }, { expected: "a 16-bit integer" })
    ),
    intTransformation("an xs:short")
  )
)

/**
 * Schema for `xs:byte` values, 8-bit signed integers, as numbers.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Byte: IntegerFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: -128, maximum: 127 }, { expected: "an 8-bit integer" })
    ),
    intTransformation("an xs:byte")
  )
)

/**
 * Type of the `Base64Binary` and `HexBinary` schemas.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface BinaryFromString extends Schema.decodeTo<Schema.Uint8Array, Schema.String> {}

/**
 * Schema for `xs:base64Binary` values as `Uint8Array`s.
 *
 * **Details**
 *
 * Decoding ignores whitespace, such as the line breaks of MIME-style Base64,
 * and requires padding. As XSD requires, the bits that padding leaves unused
 * must be zero, so `AB==` is invalid. Encoding writes Base64 without line
 * breaks.
 *
 * @see {@link HexBinary} for `xs:hexBinary`
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Base64Binary: BinaryFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Uint8Array,
    SchemaTransformation.transformEffect<Uint8Array<ArrayBufferLike>, string>({
      decode: (input, options) => {
        const compact = input.replace(/[\t\n\r ]+/g, "")
        const result = Base64.decode(compact)
        return Result.isSuccess(result) && unusedBitsAreZero(compact)
          ? Effect.succeed(result.success)
          : invalid("an xs:base64Binary", input, options)
      },
      encode: (value) => Effect.succeed(Base64.encode(value))
    })
  )
)

// XSD only allows the last character before padding to leave the unused bits
// zero, so each byte sequence has one lexical form
const unusedBitsAreZero = (input: string): boolean =>
  input.endsWith("==") ?
    "AQgw".includes(input[input.length - 3]) :
    input.endsWith("=") ?
    "AEIMQUYcgkosw048".includes(input[input.length - 2]) :
    true

/**
 * Schema for `xs:hexBinary` values as `Uint8Array`s.
 *
 * **Details**
 *
 * Decoding accepts either case after collapsing whitespace. Encoding writes
 * upper case, the canonical XSD form.
 *
 * @see {@link Base64Binary} for `xs:base64Binary`
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const HexBinary: BinaryFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Uint8Array,
    SchemaTransformation.transformEffect<Uint8Array<ArrayBufferLike>, string>({
      decode: (input, options) => {
        const result = Hex.decode(collapse(input))
        return Result.isSuccess(result) ? Effect.succeed(result.success) : invalid("an xs:hexBinary", input, options)
      },
      encode: (value) => Effect.succeed(Hex.encode(value).toUpperCase())
    })
  )
)

/**
 * Value of an `xs:date`: a calendar date with an optional timezone offset.
 *
 * **Details**
 *
 * `timezoneOffset` is in minutes east of UTC, from `-840` to `840`, and is
 * absent when the value has no timezone, which is not the same as `0` (`Z`).
 * XSD allows an offset on a date, and some services send dates such as
 * `2026-11-11-08:00`.
 *
 * @see {@link Date} for the schema
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface DateValue {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly timezoneOffset?: number | undefined
}

/**
 * Value of an `xs:time`: a time of day with an optional timezone offset.
 *
 * **Details**
 *
 * `second` can have a fraction. `timezoneOffset` is in minutes east of UTC and
 * is absent when the value has no timezone. `24:00:00`, the end of a day, is
 * kept as hour 24.
 *
 * @see {@link Time} for the schema
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface TimeValue {
  readonly hour: number
  readonly minute: number
  readonly second: number
  readonly timezoneOffset?: number | undefined
}

/**
 * Value of an `xs:dateTime`: a date and a time of day with an optional
 * timezone offset.
 *
 * **Details**
 *
 * `second` can have a fraction. `timezoneOffset` is in minutes east of UTC and
 * is absent when the value has no timezone, in which case it is a local time
 * that names no instant.
 *
 * @see {@link DateTime} for the schema
 * @see {@link toDateTime} for converting to an Effect `DateTime`
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface DateTimeValue extends DateValue, TimeValue {
  readonly timezoneOffset?: number | undefined
}

const TimezoneOffset = Schema.Int.check(
  Schema.isBetween({ minimum: -840, maximum: 840 }, { expected: "a timezone offset in minutes, from -840 to 840" })
)

// XSD 1.0 has no year 0000: the year before 0001 is -0001
const Year = Schema.Int.check(Schema.makeFilter((year: number) => year !== 0, { expected: "a year other than 0" }))

const dateFields = {
  year: Year,
  month: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
  day: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 })),
  timezoneOffset: Schema.optional(TimezoneOffset)
}

const timeFields = {
  hour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 24 })),
  minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 59 })),
  second: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 60, exclusiveMaximum: true })),
  timezoneOffset: Schema.optional(TimezoneOffset)
}

const isExistingDay = Schema.makeFilter<{ readonly year: number; readonly month: number; readonly day: number }>(
  (value) => value.day <= daysInMonth(value.year, value.month),
  { expected: "a day that exists in its month" }
)

const isEndOfDay = Schema.makeFilter<{ readonly hour: number; readonly minute: number; readonly second: number }>(
  (value) => value.hour < 24 || (value.minute === 0 && value.second === 0),
  { expected: "hour 24 only as 24:00:00" }
)

const dateTimeFields = { ...dateFields, ...timeFields }

type DateFields = typeof dateFields
type TimeFields = typeof timeFields
type DateTimeFields = typeof dateTimeFields

/**
 * Type of the `Date` schema.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface Date extends Schema.decodeTo<Schema.Struct<DateFields>, Schema.String> {}

/**
 * Type of the `Time` schema.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface Time extends Schema.decodeTo<Schema.Struct<TimeFields>, Schema.String> {}

/**
 * Type of the `DateTime` schema.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface DateTime extends Schema.decodeTo<Schema.Struct<DateTimeFields>, Schema.String> {}

/**
 * Schema for `xs:date` values as `DateValue`s.
 *
 * **Details**
 *
 * The value keeps the year, month, day and timezone offset, so a date written
 * with an offset, such as `2026-11-11-08:00`, encodes as it decodes, and a date
 * without one stays without one. `+00:00` and `-00:00` encode as `Z`. Decoding
 * checks that the day exists, and that the year is not `0000`, which XSD 1.0
 * does not have.
 *
 * **Example** (Keeping the offset of a date)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Xsd } from "effect/soap"
 *
 * Schema.decodeSync(Xsd.Date)("2026-11-11-08:00") // => { year: 2026, month: 11, day: 11, timezoneOffset: -480 }
 * Schema.encodeSync(Xsd.Date)({ year: 2026, month: 11, day: 12, timezoneOffset: 60 }) // => "2026-11-12+01:00"
 * Schema.encodeSync(Xsd.Date)({ year: 2026, month: 11, day: 12 }) // => "2026-11-12"
 * ```
 *
 * @see {@link toDateTime} for converting to an Effect `DateTime`
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Date: Date = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Struct(dateFields).check(isExistingDay),
    SchemaTransformation.transformEffect<Schema.Struct<DateFields>["Type"], string>({
      decode: (input, options) => {
        const value = parseDate(collapse(input))
        return value === undefined ? invalid("an xs:date", input, options) : Effect.succeed(value)
      },
      encode: (value) => Effect.succeed(`${formatDatePart(value)}${formatTimezone(value.timezoneOffset)}`)
    })
  )
)

/**
 * Schema for `xs:time` values as `TimeValue`s.
 *
 * **Details**
 *
 * The value keeps the timezone offset, or its absence. Fractional seconds are
 * kept as a number, so trailing zeros such as those of `08:00:00.000` are not
 * written back.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Time: Time = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Struct(timeFields).check(isEndOfDay),
    SchemaTransformation.transformEffect<Schema.Struct<TimeFields>["Type"], string>({
      decode: (input, options) => {
        const value = parseTime(collapse(input))
        return value === undefined ? invalid("an xs:time", input, options) : Effect.succeed(value)
      },
      encode: (value) => Effect.succeed(`${formatTimePart(value)}${formatTimezone(value.timezoneOffset)}`)
    })
  )
)

/**
 * Schema for `xs:dateTime` values as `DateTimeValue`s.
 *
 * **Details**
 *
 * The value keeps the timezone offset, or its absence. Fractional seconds are
 * kept as a number, so trailing zeros are not written back. Use `toDateTime`
 * to get an Effect `DateTime` from a value with an offset.
 *
 * **Example** (Converting a timestamp with an offset)
 *
 * ```ts import.meta.vitest
 * import { DateTime, Option, Schema } from "effect"
 * import { Xsd } from "effect/soap"
 *
 * const value = Schema.decodeSync(Xsd.DateTime)("2026-11-11T08:30:00.000-08:00")
 * value // => { year: 2026, month: 11, day: 11, hour: 8, minute: 30, second: 0, timezoneOffset: -480 }
 * Xsd.toDateTime(value).pipe(Option.map(DateTime.formatIso)) // => Option.some("2026-11-11T16:30:00.000Z")
 * ```
 *
 * @see {@link toDateTime} for converting to an Effect `DateTime`
 * @see {@link fromDateTime} for converting from an Effect `DateTime`
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const DateTime: DateTime = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Struct(dateTimeFields).check(isExistingDay, isEndOfDay),
    SchemaTransformation.transformEffect<Schema.Struct<DateTimeFields>["Type"], string>({
      decode: (input, options) => {
        const value = parseDateTime(collapse(input))
        return value === undefined ? invalid("an xs:dateTime", input, options) : Effect.succeed(value)
      },
      encode: (value) =>
        Effect.succeed(`${formatDatePart(value)}T${formatTimePart(value)}${formatTimezone(value.timezoneOffset)}`)
    })
  )
)

/**
 * Converts a date or date-time value with a timezone offset to an Effect
 * `DateTime` in that offset.
 *
 * **Details**
 *
 * A date converts to the start of the day in its offset. Returns `None` when
 * the value has no timezone, since it names no instant, or when it is outside
 * the range of `DateTime`. Fractions of a millisecond are dropped.
 *
 * @see {@link fromDateTime} for the inverse operation
 *
 * @stability experimental
 * @category converting
 * @since 4.2.1
 */
export const toDateTime = (value: DateValue | DateTimeValue): Option.Option<DateTime_.Zoned> => {
  const offset = value.timezoneOffset
  if (offset === undefined) return Option.none()
  const time = "hour" in value ? value : undefined
  const date = new globalThis.Date(0)
  date.setUTCFullYear(value.year, value.month - 1, value.day)
  date.setUTCHours(time?.hour ?? 0, time?.minute ?? 0, 0, Math.floor(Math.round((time?.second ?? 0) * 1e6) / 1000))
  const epochMillis = date.getTime() - offset * 60_000
  return Number.isNaN(epochMillis) ?
    Option.none() :
    DateTime_.makeZoned(epochMillis, { timeZone: DateTime_.zoneMakeOffset(offset * 60_000) })
}

/**
 * Converts an Effect `DateTime` to a date-time value.
 *
 * **Details**
 *
 * A zoned `DateTime` keeps its offset, rounded to minutes, and a UTC one gets
 * the offset `0`, written as `Z`.
 *
 * @see {@link toDateTime} for the inverse operation
 * @see {@link dateFromDateTime} for the date part
 *
 * @stability experimental
 * @category converting
 * @since 4.2.1
 */
export const fromDateTime = (dateTime: DateTime_.DateTime): DateTimeValue => {
  const offset = DateTime_.isZoned(dateTime) ? Math.round(DateTime_.zonedOffset(dateTime) / 60_000) : 0
  const date = new globalThis.Date(DateTime_.toEpochMillis(dateTime) + offset * 60_000)
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds() + date.getUTCMilliseconds() / 1000,
    timezoneOffset: offset
  }
}

/**
 * Converts an Effect `DateTime` to the date value of its day, in its offset.
 *
 * **Details**
 *
 * A zoned `DateTime` keeps its offset, rounded to minutes, and a UTC one gets
 * the offset `0`. Drop `timezoneOffset` from the result for a date without a
 * timezone.
 *
 * @see {@link fromDateTime} for a date-time value
 *
 * @stability experimental
 * @category converting
 * @since 4.2.1
 */
export const dateFromDateTime = (dateTime: DateTime_.DateTime): DateValue => {
  const value = fromDateTime(dateTime)
  return { year: value.year, month: value.month, day: value.day, timezoneOffset: value.timezoneOffset }
}

/**
 * Type of the `Any` schema.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export interface Any extends Schema.refine<Xml.Element, Schema.Unknown> {}

/**
 * Schema for raw elements, like `xs:any`.
 *
 * **Details**
 *
 * A struct field whose schema is `Any`, or an array or optional `Any`, gets
 * the child elements that no other field of the struct reads, in document
 * order. A single `Any` field takes one element and fails when there are more.
 * With `Soap.child({ name })`, the field instead reads the element of that name.
 * Encoding writes the elements as they are. Elements must have a `namespace`,
 * `localName` and `namespaces`, as decoded elements do, so that encoding can
 * declare the prefixes they use.
 *
 * **Example** (Keeping unknown elements)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Soap, Xsd } from "effect/soap"
 *
 * // From <detail><code>E1</code><a>1</a><b/></detail>, `rest` gets <a> and <b>
 * const Detail = Schema.Struct({
 *   code: Schema.String,
 *   rest: Schema.Array(Xsd.Any)
 * }).pipe(Soap.element("", "detail"))
 * ```
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const Any: Any = Schema.Unknown.pipe(
  Schema.refine(isNamespacedElement, { expected: "an XML element", [anyKey]: true })
)

// -----------------------------------------------------------------------------
// Lexical forms
// -----------------------------------------------------------------------------

const decimalPattern = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/
const timezonePattern = "(Z|[+-]\\d{2}:\\d{2})?"
const datePattern = new RegExp(`^(-?(?:[1-9]\\d{3,}|0\\d{3}))-(\\d{2})-(\\d{2})${timezonePattern}$`)
const timePattern = new RegExp(`^(\\d{2}):(\\d{2}):(\\d{2}(?:\\.\\d+)?)${timezonePattern}$`)
const dateTimePattern = new RegExp(
  `^(-?(?:[1-9]\\d{3,}|0\\d{3}))-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2}(?:\\.\\d+)?)${timezonePattern}$`
)

function parseDecimal(input: string): BigDecimal_.BigDecimal | undefined {
  const match = decimalPattern.exec(input)
  if (match === null) return undefined
  const fraction = match[3] ?? match[4] ?? ""
  return BigDecimal_.make(BigInt(`${match[1]}${(match[2] ?? "") + fraction}`), fraction.length)
}

function formatDecimal(value: BigDecimal_.BigDecimal): string {
  const negative = value.value < bigint0
  const digits = String(negative ? -value.value : value.value)
  let out: string
  if (value.scale <= 0) {
    out = value.value === bigint0 ? "0" : digits + "0".repeat(-value.scale)
  } else {
    const padded = digits.padStart(value.scale + 1, "0")
    out = `${padded.slice(0, padded.length - value.scale)}.${padded.slice(padded.length - value.scale)}`
  }
  return negative ? `-${out}` : out
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

function parseTimezone(input: string | undefined): number | undefined | null {
  if (input === undefined) return undefined
  if (input === "Z") return 0
  const hours = Number(input.slice(1, 3))
  const minutes = Number(input.slice(4, 6))
  if (minutes > 59 || hours > 14 || (hours === 14 && minutes > 0)) return null
  return (input[0] === "-" ? -1 : 1) * (hours * 60 + minutes)
}

function formatTimezone(offset: number | undefined): string {
  if (offset === undefined) return ""
  if (offset === 0) return "Z"
  const minutes = Math.abs(offset)
  return `${offset < 0 ? "-" : "+"}${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`
}

function pad2(value: number): string {
  return String(value).padStart(2, "0")
}

function parseDateParts(
  year: string,
  month: string,
  day: string
): { readonly year: number; readonly month: number; readonly day: number } | undefined {
  const parts = { year: Number(year), month: Number(month), day: Number(day) }
  return parts.year !== 0 && parts.month >= 1 && parts.month <= 12 && parts.day >= 1 &&
      parts.day <= daysInMonth(parts.year, parts.month)
    ? parts
    : undefined
}

function parseTimeParts(
  hour: string,
  minute: string,
  second: string
): { readonly hour: number; readonly minute: number; readonly second: number } | undefined {
  const parts = { hour: Number(hour), minute: Number(minute), second: Number(second) }
  if (parts.minute > 59 || parts.second >= 60) return undefined
  if (parts.hour > 24 || (parts.hour === 24 && (parts.minute !== 0 || parts.second !== 0))) return undefined
  return parts
}

function withTimezone<A extends object>(parts: A, timezone: string | undefined): A | undefined {
  const offset = parseTimezone(timezone)
  if (offset === null) return undefined
  return offset === undefined ? parts : { ...parts, timezoneOffset: offset }
}

function parseDate(input: string): Schema.Struct<DateFields>["Type"] | undefined {
  const match = datePattern.exec(input)
  if (match === null) return undefined
  const date = parseDateParts(match[1], match[2], match[3])
  return date && withTimezone(date, match[4])
}

function parseTime(input: string): Schema.Struct<TimeFields>["Type"] | undefined {
  const match = timePattern.exec(input)
  if (match === null) return undefined
  const time = parseTimeParts(match[1], match[2], match[3])
  return time && withTimezone(time, match[4])
}

function parseDateTime(input: string): Schema.Struct<DateTimeFields>["Type"] | undefined {
  const match = dateTimePattern.exec(input)
  if (match === null) return undefined
  const date = parseDateParts(match[1], match[2], match[3])
  const time = parseTimeParts(match[4], match[5], match[6])
  return date && time && withTimezone({ ...date, ...time }, match[7])
}

function formatDatePart(value: { readonly year: number; readonly month: number; readonly day: number }): string {
  const year = String(Math.abs(value.year)).padStart(4, "0")
  return `${value.year < 0 ? "-" : ""}${year}-${pad2(value.month)}-${pad2(value.day)}`
}

function formatTimePart(value: { readonly hour: number; readonly minute: number; readonly second: number }): string {
  const second = formatDouble(value.second)
  const dot = second.indexOf(".")
  const whole = dot === -1 ? second : second.slice(0, dot)
  return `${pad2(value.hour)}:${pad2(value.minute)}:${whole.padStart(2, "0")}${dot === -1 ? "" : second.slice(dot)}`
}
