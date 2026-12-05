/**
 * Exact decimal quantities with units, such as `12.5 k€`, `3 %`, `40 EUR/seat`,
 * `26.2 mi`, or `90 km/h`.
 *
 * **The model**
 *
 * - A `Dimension` is a product of named base dimensions with integer
 *   exponents (`kg·m·s^-2`): multiplying dimensions adds exponents.
 * - A `Unit` is a dimension and an exact, positive conversion factor to the
 *   dimension's base unit: `k€` is `EUR` × 10^3, `%` is dimensionless ×
 *   10^-2, a mile is `m` × 1609.344, an hour `s` × 3600, a kilometre per hour
 *   `m/s` × 5/18. Factors are rationals kept in one canonical form, so units
 *   with equal factors are equal however they were built.
 * - A `Quantity` is an exact decimal amount in a unit. Quantities that denote
 *   the same value in different units (`1 mi` and `1609.344 m`) are `Equal`
 *   and hash equally.
 * - Readings on scales with an offset (temperatures in °C or °F) are not
 *   quantities but points: see `QuantityPoint`.
 *
 * As in dimensional analysis generally, a dimension does not tell kinds of
 * quantity apart: a torque in `N·m` equals an energy in `J`. Types of the
 * program, or base dimensions of their own, keep such kinds apart.
 *
 * **Exactness**
 *
 * No value is rounded unless a function says so. Converting between units
 * that differ by a power of ten always succeeds; other factors can leave an
 * amount with no finite decimal (1 minute is 1/60 hour), so `convert` returns
 * `"non-terminating"` there, and `convertRounded`, `round`, or a codec's
 * `precision` round explicitly. A quotient or a negative power is always exact:
 * what has no finite decimal stays in its unit's factor (`1 km ÷ 3 min` is
 * `1 km/min×1/3`, exactly `20 km/h`). Operations not defined for every input return
 * their value or the reason they have none (`Outcome`), allocating nothing. Writers fail rather than round when no precision is given.
 *
 * Adding or subtracting quantities in two units of one dimension gives a
 * result in the first operand's unit when every amount of the second
 * converts into it exactly, else in the second's when the reverse holds,
 * else in a unit dividing both: the choice depends on the units only, never
 * on the amounts, and the result is always exact.
 *
 * **Money**
 *
 * Currencies are dimensions, not units of one another: exchange rates change,
 * so a rate is a quantity (`1.0825 USD/EUR`), and `EUR × USD/EUR` is `USD`,
 * checked by the types. Amounts are rounded to the cent only by `round`,
 * `allocate` splits a total into parts that sum back to it exactly, and
 * `prorate` takes a share of one.
 *
 * **Types**
 *
 * Units and quantities carry their dimension's exponents as a type parameter,
 * so adding euros to metres, or converting euros to seats, is a compile-time
 * error, and products compute their dimension. Values read from text or
 * decoded by a schema have a dimension known only at runtime; `refine`
 * checks it and restores the type.
 *
 * **Text**
 *
 * Units are read from text with an explicit vocabulary: declared base
 * dimension names and symbols with their powers of ten or exact factors, such
 * as `k€: 3` or `mi: "1609.344"`. There are no implicit SI prefixes, and an
 * unknown token is an error rather than a new dimension.
 *
 * @stability unstable
 * @since 4.2.1
 */
import * as BigDecimal from "./BigDecimal.ts"
import type * as Brand from "./Brand.ts"
import * as Combiner from "./Combiner.ts"
import * as Data from "./Data.ts"
import * as Dimension from "./Dimension.ts"
import * as Equal from "./Equal.ts"
import * as Equ from "./Equivalence.ts"
import { dual } from "./Function.ts"
import * as Hash from "./Hash.ts"
import type { Inspectable } from "./Inspectable.ts"
import * as internal from "./internal/dimension.ts"
import * as Option from "./Option.ts"
import * as order from "./Order.ts"
import type { Pipeable } from "./Pipeable.ts"
import { hasProperty } from "./Predicate.ts"
import * as Reducer from "./Reducer.ts"
import * as Result from "./Result.ts"
import type * as Types from "./Types.ts"

const TypeId = "~effect/Quantity"

const UnitTypeId = "~effect/Quantity/Unit"

const QuantityErrorTypeId = "~effect/Quantity/QuantityError"

type Exponents = Dimension.Exponents

// One dimension, known at compile time: quantities of a dimension known only at runtime are refined first
// (`refine`, `hasDimension`), so that an operation on them cannot meet two dimensions and throw
type SameAs<A extends Exponents, B extends Exponents> = Unknown<A> extends true ?
  { readonly "dimension unknown at compile time: refine the quantity first": A }
  : Dimension.SameAs<A, B>

// A dimension not fully known: any name, an exponent not a literal, or an exponent that may be absent
type Unknown<A> = string extends keyof A ? true
  : number extends A[keyof A] ? true
  : { [K in keyof A]-?: {} extends Pick<A, K> ? K : never }[keyof A] extends never ? false
  : true

/**
 * A plain number: a `number`, a `bigint`, or a `BigDecimal`. A non-integer
 * `number` is read through its shortest decimal form, so `0.1` is exactly one
 * tenth.
 *
 * **Gotchas**
 *
 * Quantities are exact: there is no infinite or not-a-number quantity. A
 * `number` that is `NaN` or infinite makes `prorate` return `"out-of-domain"`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type Scalar = number | bigint | BigDecimal.BigDecimal

// An integer known at compile time: a literal, never NaN, infinite, or fractional; the messages name the way out
type IntegerLiteral<N, Runtime extends string, Fraction extends string> = number extends N ?
  { readonly [_ in `a number known only at runtime may be NaN, infinite or fractional: ${Runtime}`]: N }
  : `${N & number}` extends `${string}.${string}` | `${string}e${string}` | "NaN" | "Infinity" | "-Infinity" ?
    { readonly [_ in `not an integer: ${Fraction}`]: N }
  : internal.TooLong<`${N & number}`> extends true ?
    { readonly [_ in `16 digits or more, maybe unsafe: ${Runtime}`]: N }
  : unknown

type Factor<N> = IntegerLiteral<N, "use timesNumber", "use timesBigDecimal">

/**
 * Where and how to round a result: `scale` is the number of decimal places
 * kept in the amount (negative to round to tens, hundreds, …), and `mode` is
 * required, so every rounding is explicit. A scale that is not a safe
 * integer makes the division return `"out-of-range"`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Rounding {
  readonly scale: number
  readonly mode: BigDecimal.RoundingMode
}

/**
 * Why an operation has no result, named by its meaning.
 *
 * **Details**
 *
 * - `"division-by-zero"`: the value does not exist (`x / 0`, a negative
 *   power of zero, shares of a zero total).
 * - `"non-terminating"`: the exact value exists but its decimal expansion
 *   never ends (`1 / 3`, one minute in hours): round it explicitly.
 * - `"out-of-domain"`: an argument outside the operation's domain (a
 *   quantum or unit factor that is not positive, negative ratios, bounds out
 *   of order).
 * - `"out-of-range"`: the result exceeds what a quantity holds (a scale past
 *   the safe integers).
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type Undefined = "division-by-zero" | "non-terminating" | "out-of-domain" | "out-of-range"

/**
 * The result of an operation that is not defined for every input: the value,
 * or the reason it has none, as a string literal. Nothing is allocated for
 * either; each operation's type names exactly the reasons it can return.
 *
 * **When to use**
 *
 * Use to read a partial operation's result without allocating: narrow it
 * with `isDefined` (or `typeof result === "string"`), or turn it into an
 * `Option` or a `Result` with `toOption` and `toResult` where a pipeline
 * wants one.
 *
 * **Example** (A division, its reason, and as an Option)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Option, Quantity, QuantitySI } from "effect"
 *
 * const { m, s } = QuantitySI.units
 * const metres = (n: bigint) => Quantity.make(BigDecimal.fromBigInt(n), m)
 * const seconds = (n: bigint) => Quantity.make(BigDecimal.fromBigInt(n), s)
 *
 * const speed = Quantity.divide(metres(10n), seconds(4n))
 * Quantity.isDefined(speed) ? Quantity.format(speed) : speed // => "2.5 m·s^-1"
 * Quantity.divide(metres(1n), seconds(0n)) // => "division-by-zero"
 * Quantity.isDefined(Quantity.divide(metres(1n), seconds(3n))) // => true
 * Option.isSome(Quantity.toOption(speed)) // => true
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type Outcome<A, R extends Undefined = Undefined> = A | R

/**
 * Checks whether an outcome holds a value rather than a reason.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isDefined = <A, R extends Undefined>(outcome: Outcome<A, R>): outcome is A => typeof outcome !== "string"

/**
 * An outcome as an `Option`: `Some` of its value, `None` for a reason.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const toOption = <A, R extends Undefined>(outcome: Outcome<A, R>): Option.Option<A> =>
  typeof outcome === "string" ? Option.none() : Option.some(outcome as A)

/**
 * An outcome as a `Result`: its value, or its reason as the failure.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const toResult = <A, R extends Undefined>(outcome: Outcome<A, R>): Result.Result<A, R> =>
  typeof outcome === "string" ? Result.fail(outcome as R) : Result.succeed(outcome as A)

// What an operation on quantities of one dimension returns, by name
interface Results<A extends Exponents> {
  readonly quantity: Quantity<A>
  readonly quantities: Array<Quantity<A>>
  readonly boolean: boolean
  readonly ratio: Outcome<Quantity<{}>, "division-by-zero" | "out-of-range">
  readonly quotient: Outcome<readonly [quotient: bigint, remainder: Quantity<A>], "division-by-zero">
  readonly remainder: Outcome<Quantity<A>, "division-by-zero">
  readonly rounded: Outcome<Quantity<A>, "out-of-domain">
  readonly prorated: Outcome<Quantity<A>, "division-by-zero" | "out-of-domain">
  readonly allocated: Outcome<Array<Quantity<A>>, "out-of-domain">
  readonly partitioned: Outcome<Array<Quantity<A>>, "out-of-domain">
}

// Options of an operation, by name; `C` is the compile-time check put on their quantities
interface Options<B extends Exponents, C = unknown> {
  readonly range: { readonly minimum: Quantity<B> & C; readonly maximum: Quantity<B> & C }
  readonly round: { readonly quantum: Quantity<B> & C; readonly mode: BigDecimal.RoundingMode }
  readonly allocate: { readonly ratios: ReadonlyArray<number | bigint>; readonly quantum: Quantity<B> & C }
  readonly split: { readonly parts: number; readonly quantum: Quantity<B> & C }
  readonly partition: { readonly breakpoints: ReadonlyArray<Quantity<B> & C> }
  readonly prorate: {
    readonly part: Scalar
    readonly whole: Scalar
    readonly quantum: Quantity<B> & C
    readonly mode: BigDecimal.RoundingMode
  }
}

// A dual operation on two quantities of one dimension. The check sits on
// either argument, so a generic call (such as `make(…)`) infers in both places.
type Binary<R extends keyof Results<Exponents>> = {
  <B extends Exponents>(that: Quantity<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Results<A>[R]
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B> & SameAs<A, B>): Results<A>[R]
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, that: Quantity<B>): Results<A>[R]
}

// A dual operation on a quantity and options holding quantities of its dimension
type WithOptions<O extends keyof Options<Exponents>, R extends keyof Results<Exponents>> = {
  <B extends Exponents>(
    options: Options<B>[O]
  ): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Results<A>[R]
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, options: Options<B, SameAs<A, B>>[O]): Results<A>[R]
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, options: Options<B>[O]): Results<A>[R]
}

/**
 * Represents a unit: a dimension and an exact, positive conversion factor
 * to the dimension's base unit.
 *
 * **Details**
 *
 * The factor is `numerator / denominator × 10^scale`. An amount `a` denotes
 * `a × factor` of the dimension's base unit: `k€` is `EUR` with factor
 * `10^3`, a mile is `m` with factor `1609.344`, an hour is `s` with factor
 * `3600`, a kilometre per hour is `m·s^-1` with factor `5/18`. Most units are
 * powers of ten (`numerator` and `denominator` are `1`). The type parameter
 * is the dimension's exponents.
 *
 * **Gotchas**
 *
 * Products and powers of units add and multiply their scales. A result
 * past a safe integer (2^53) is a defect, as a numeric overflow is: no unit
 * in use comes near it, and literals of 16 digits or more do not compile.
 *
 * @see {@link makeUnit} for creating units
 * @see {@link parseUnit} for reading units from text
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Unit<out D extends Exponents = Exponents> extends Pipeable, Equal.Equal, Inspectable {
  readonly [UnitTypeId]: { readonly _D: Types.Covariant<D> }
  readonly dimension: Dimension.Dimension<D>
  readonly scale: Scale
  /** With `denominator` and `scale`, the unit's factor: `numerator / denominator × 10^scale`. */
  readonly numerator: bigint
  /** With `numerator` and `scale`, the unit's factor: `numerator / denominator × 10^scale`. */
  readonly denominator: bigint
}

/**
 * A unit's scale: a safe integer, the power of ten of the unit. A `number`
 * known only at runtime becomes one through `toScale`, so a unit of any other
 * scale cannot be built.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type Scale = Brand.Branded<number, "effect/Quantity/Scale">

/**
 * Checks a number known only at runtime as a scale: `"out-of-domain"` unless
 * it is a safe integer.
 *
 * **Example** (A scale read from configuration)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Quantity } from "effect"
 *
 * const scale: number = JSON.parse("3")
 *
 * const checked = Quantity.toScale(scale)
 * Quantity.isDefined(checked) && Quantity.formatUnit(Quantity.makeUnit(Dimension.make("EUR"), checked)) // => "EUR×10^3"
 * Quantity.toScale(0.5) // => "out-of-domain"
 * ```
 *
 * @see {@link makeUnit} for making a unit of it
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const toScale = (n: number): Outcome<Scale, "out-of-domain"> =>
  Number.isSafeInteger(n) ? (n + 0) as Scale : "out-of-domain"

// A scale argument: a checked Scale, or an integer literal
type ScaleArgument<S> = S extends Brand.Brand<"effect/Quantity/Scale"> ? unknown
  : IntegerLiteral<S, "check it with toScale", "scales are integers">

/**
 * Represents an exact decimal amount in a unit.
 *
 * **Details**
 *
 * Equality and hashing compare the denoted value, so `1 k€` and `1000 €` are
 * `Equal`. Use `amount` and `unit` to inspect how a quantity is written. The
 * type parameter is the dimension's exponents.
 *
 * **Gotchas**
 *
 * The amount is stored as integer digits and a power of ten, kept as a plain
 * number while it is a safe integer, so arithmetic allocates only its result.
 * `amount` builds a `BigDecimal` on each access: read it at the boundaries,
 * not in hot loops.
 *
 * @see {@link make} for creating quantities
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Quantity<out D extends Exponents = Exponents> extends Pipeable, Equal.Equal, Inspectable {
  readonly [TypeId]: { readonly _D: Types.Covariant<D> }
  readonly amount: BigDecimal.BigDecimal
  readonly unit: Unit<D>
}

/**
 * Error raised for invalid units, vocabularies, or text, and for quantities
 * of different dimensions combined at runtime.
 *
 * @see {@link isQuantityError} for narrowing unknown values
 * @stability unstable
 * @category errors
 * @since 4.2.1
 */
export class QuantityError extends Data.TaggedError("QuantityError")<{
  readonly message: string
  readonly input?: string
}> {
  readonly [QuantityErrorTypeId]: typeof QuantityErrorTypeId = QuantityErrorTypeId
}

/**
 * Checks whether a value is a `QuantityError`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isQuantityError = (u: unknown): u is QuantityError => hasProperty(u, QuantityErrorTypeId)

const invalid = (message: string): never => {
  throw new QuantityError({ message })
}

const attempt = <A>(evaluate: () => A): Result.Result<A, QuantityError> =>
  Result.try({
    try: evaluate,
    catch: (error) => {
      if (isQuantityError(error)) return error
      if (Dimension.isDimensionError(error)) return new QuantityError({ message: error.message })
      throw error
    }
  })

// The largest exponent of an amount, and the largest scale of a unit: two of them added stay a safe integer
const maximumExponent = 2 ** 50

const checkScale = (scale: number): number =>
  Number.isSafeInteger(scale) && Math.abs(scale) <= maximumExponent
    ? scale
    : invalid(`scale must be an integer within ±${maximumExponent}, received ${scale}`)

const variance = { _D: (_: never) => _ }

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

// Units are interned per dimension (on the dimension's units slot), so equal
// units are usually one object, carrying their hash and caches of their
// inverse and products. Caches are bounded; past them, units are built
// uninterned, which stays correct since equality falls back to the fields.
const unitLimit = 64

const productLimit = 64

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
interface UnitImpl extends Omit<Unit<any>, "pipe"> {}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
class UnitImpl extends internal.Value {
  readonly dimension: Dimension.Dimension
  readonly scale: Scale
  readonly numerator: bigint
  readonly denominator: bigint
  // A power of ten (numerator and denominator 1): the units every fast path takes
  readonly decimal: boolean
  readonly hash: number
  inverse: UnitImpl | undefined = undefined
  products: Map<UnitImpl, UnitImpl> | undefined = undefined
  // Its text, written once: units are interned
  text: string | undefined = undefined
  constructor(dimension: Dimension.Dimension, scale: number, numerator: bigint, denominator: bigint) {
    super()
    this.dimension = dimension
    this.scale = scale as Scale
    this.numerator = numerator
    this.denominator = denominator
    this.decimal = numerator === bigOne && denominator === bigOne
    const h = Hash.combine(Hash.hash(dimension), Hash.number(scale))
    this.hash = this.decimal ? h : Hash.combine(h, Hash.string(`${numerator}/${denominator}`))
  }
  get [UnitTypeId]() {
    return variance
  }
  [Equal.symbol](that: unknown): boolean {
    return isUnit(that) && UnitEquivalence(this, that)
  }
  [Hash.symbol](): number {
    return this.hash
  }
  override toString() {
    return `Unit(${formatUnit(this)})`
  }
  toJSON() {
    return { _id: "Unit", value: formatUnit(this) }
  }
}

const bigZero = BigInt(0)
const bigOne = BigInt(1)
const bigTen = BigInt(10)

const gcd = (a: bigint, b: bigint): bigint => {
  if (a < 0) a = -a
  if (b < 0) b = -b
  while (b !== BigInt(0)) [a, b] = [b, a % b]
  return a
}

// A unit of a dimension and a factor `numerator / denominator × 10^scale`, positive: reduced, with the powers
// of ten of both moved into the scale, so equal factors are equal fields
// A power of ten of the base unit: the units every fast path makes, interned by scale
const uncheckedUnit = <D extends Exponents>(dimension: Dimension.Dimension<D>, scale: number): Unit<D> => {
  const slot = dimension as unknown as { [internal.unitsSlot]: Map<number | string, UnitImpl> | undefined }
  let units = slot[internal.unitsSlot]
  const cached = units?.get(scale)
  if (cached !== undefined) return cached as any
  checkScale(scale)
  const self = new UnitImpl(dimension, scale, bigOne, bigOne)
  if (units === undefined) units = slot[internal.unitsSlot] = new Map()
  if (units.size < unitLimit) units.set(scale, self)
  return self as any
}

// The most bits a unit's factor has, numerator and denominator together (about 20,000 digits): a unit is a
// physical scale, and a larger factor (`eV^999·eV^999·…`) would cost seconds to compute before any check
const maximumFactorBits = 65_536

const bitLength = (n: bigint): number => n === bigZero ? 0 : (n < bigZero ? -n : n).toString(16).length * 4

// A lower bound on `floor(log2 n)` for `n >= 1`: `bitLength` counts whole hexadecimal digits, up to three bits over
const leastLog2 = (n: bigint): number => n > bigOne ? Math.max(1, bitLength(n) - 4) : 0

const checkFactorBits = (bits: number): void => {
  if (bits > maximumFactorBits) {
    throw new QuantityError({ message: `a unit's factor past ${maximumFactorBits} bits` })
  }
}

// Zero bits a power of two's hexadecimal leaves unused in its top digit
const lowZeroBits = (power: bigint): number => {
  const top = power.toString(16).charCodeAt(0)
  return top === 49 ? 3 : top === 50 ? 2 : top === 52 ? 1 : 0
}

// The fives of n divided out, by squares of five first; the quotient left in `removedFives`
let removedFives = bigOne
const removeFives = (n: bigint): number => {
  let count = 0
  const powers: Array<bigint> = [BigInt(5)]
  while (n % powers[powers.length - 1] === bigZero) {
    n /= powers[powers.length - 1]
    count += 2 ** (powers.length - 1)
    powers.push(powers[powers.length - 1] * powers[powers.length - 1])
  }
  for (let i = powers.length - 1; i >= 0; i--) {
    if (n % powers[i] === bigZero) {
      n /= powers[i]
      count += 2 ** i
    }
  }
  removedFives = n
  return count
}

const factoredUnit = <D extends Exponents>(
  dimension: Dimension.Dimension<D>,
  scale: number,
  numerator: bigint,
  denominator: bigint
): Unit<D> => {
  checkFactorBits(bitLength(numerator) + bitLength(denominator))
  {
    // One form per factor: reduced, the denominator coprime to 10 (its twos and fives moved to the numerator
    // and the scale), the numerator without trailing zeros
    const g = gcd(numerator, denominator)
    numerator /= g
    denominator /= g
    // Counted, not divided out one at a time: a factor may have thousands of them
    const twos = bitLength(denominator & -denominator) - 1 - lowZeroBits(denominator & -denominator)
    denominator >>= BigInt(twos)
    const fives = removeFives(denominator)
    denominator = removedFives
    const k = Math.max(twos, fives)
    if (k > 0) {
      numerator *= BigInt(2) ** BigInt(k - twos) * BigInt(5) ** BigInt(k - fives)
      scale -= k
    }
    const text = numerator.toString()
    let zeros = 0
    while (zeros < text.length - 1 && text.charCodeAt(text.length - 1 - zeros) === 48) zeros++
    if (zeros > 0) {
      numerator /= bigTen ** BigInt(zeros)
      scale += zeros
    }
  }
  if (numerator === bigOne && denominator === bigOne) return uncheckedUnit(dimension, scale)
  // Inverting a factor moves its powers of two and five into the scale: kept within the bound with room for them,
  // so every unit's inverse can be made
  if (Math.abs(scale) + bitLength(numerator) + bitLength(denominator) > maximumExponent) {
    invalid(`scale must be an integer within ±${maximumExponent} with room for its factor, received ${scale}`)
  }
  // A fraction is written whole, its power of ten multiplied in (`5/18`): its digits are bounded with the factor's
  if (denominator !== bigOne) checkFactorBits(bitLength(numerator) + bitLength(denominator) + Math.abs(scale) * 4)
  const key = `${scale}:${numerator}/${denominator}`
  const slot = dimension as unknown as { [internal.unitsSlot]: Map<number | string, UnitImpl> | undefined }
  let units = slot[internal.unitsSlot]
  const cached = units?.get(key)
  if (cached !== undefined) return cached as any
  const self = new UnitImpl(dimension, scale, numerator, denominator)
  if (units === undefined) units = slot[internal.unitsSlot] = new Map()
  if (units.size < unitLimit) units.set(key, self)
  return self as any
}

/**
 * Checks whether a value is a `Unit`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isUnit = (u: unknown): u is Unit => hasProperty(u, UnitTypeId)

/**
 * Creates a unit from a dimension and a decimal scale, `0` by default: an
 * integer literal, so that the unit is valid by construction.
 *
 * **Example** (Declaring scaled units)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const kiloEuro = Quantity.makeUnit(EUR, 3)
 * const percent = Quantity.makeUnit(Dimension.dimensionless, -2)
 *
 * Quantity.formatUnit(kiloEuro) // => "EUR×10^3"
 * Quantity.formatUnit(percent) // => "1×10^-2"
 * ```
 *
 * @see {@link toScale} for a scale known only at runtime
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const makeUnit = <D extends Exponents, const S extends number = 0>(
  dimension: Dimension.Dimension<D>,
  scale?: S & ScaleArgument<S>
): Unit<D> => uncheckedUnit(dimension, scale === undefined ? 0 : checkScale(scale))

/**
 * Defines a unit as a positive quantity of its dimension: a mile is
 * `1609.344 m`, an hour `3600 s`, a pound `0.45359237 kg`. `"out-of-domain"` when the
 * quantity is not positive.
 *
 * **Details**
 *
 * The unit's factor is exact: the quantity's value in the base unit. Units
 * defined this way compose like any other: a kilometre per hour is
 * `divideUnit(km, hour)`, whose factor is `5/18` of `m/s`. Conversions
 * between them are exact when the amount has a finite decimal in the target
 * unit, and `"non-terminating"` otherwise (see `convert`).
 *
 * **Example** (Miles and hours)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const m = Quantity.makeUnit(Dimension.make("m"))
 * const mile = Quantity.defineUnit(Quantity.make(BigDecimal.fromStringUnsafe("1609.344"), m))
 * if (!Quantity.isDefined(mile)) throw new Error(mile) // a positive amount defines a unit
 * const twoMiles = Quantity.make(BigDecimal.fromBigInt(2n), mile)
 *
 * const inMetres = Quantity.convert(twoMiles, m)
 * Quantity.isDefined(inMetres) && Quantity.format(inMetres) // => "3218.688 m"
 * Quantity.formatUnit(mile) // => "m×1609.344"
 * ```
 *
 * @see {@link makeUnit} for a power of ten of the base unit
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const defineUnit = <D extends Exponents>(quantity: Quantity<D>): Outcome<Unit<D>, "out-of-domain"> => {
  const self = quantity as unknown as QuantityImpl
  if (signDigits(self.digits) <= 0) return "out-of-domain"
  const unit = self.unit as UnitImpl
  return factoredUnit(
    unit.dimension,
    self.exponent + unit.scale,
    toBigInt(self.digits) * unit.numerator,
    unit.denominator
  ) as unknown as Unit<D>
}

/**
 * The dimensionless unit at scale `0`, the unit of plain numbers.
 *
 * @stability unstable
 * @category constants
 * @since 4.2.1
 */
export const one: Unit<{}> = uncheckedUnit(Dimension.dimensionless, 0)

/**
 * Multiplies two units: dimensions multiply and scales add.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const multiplyUnit: {
  <B extends Exponents>(that: Unit<B>): <A extends Exponents>(self: Unit<A>) => Unit<Dimension.Multiply<A, B>>
  <A extends Exponents, B extends Exponents>(self: Unit<A>, that: Unit<B>): Unit<Dimension.Multiply<A, B>>
} = dual(2, (self: UnitImpl, that: UnitImpl): Unit => {
  let products = self.products
  const cached = products?.get(that)
  if (cached !== undefined) return cached
  const dimension = withinDimension(() => Dimension.multiply(self.dimension, that.dimension))
  const scale = checkScale(self.scale + that.scale)
  const product = (self.decimal && that.decimal
    ? uncheckedUnit(dimension, scale)
    : (checkFactorBits(
      bitLength(self.numerator) + bitLength(that.numerator) + bitLength(self.denominator) +
        bitLength(that.denominator) - 8
    ),
      factoredUnit(dimension, scale, self.numerator * that.numerator, self.denominator * that.denominator))) as UnitImpl
  if (products === undefined) products = self.products = new Map()
  if (products.size < productLimit) products.set(that, product)
  return product
})

/**
 * Raises a unit to an integer power: the dimension's exponents and the scale
 * are multiplied.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const powUnit: {
  <const N extends number>(
    n: N & IntegerLiteral<N, "units are raised to literal powers", "units are raised to integer powers">
  ): <A extends Exponents>(self: Unit<A>) => Unit<Dimension.Pow<A, N>>
  <A extends Exponents, const N extends number>(
    self: Unit<A>,
    n: N & IntegerLiteral<N, "units are raised to literal powers", "units are raised to integer powers">
  ): Unit<Dimension.Pow<A, N>>
} = dual(2, (self: Unit, n: number): Unit => {
  if (!Number.isSafeInteger(n)) throw new QuantityError({ message: `a unit is raised to an integer power, not ${n}` })
  return raiseUnit(self, n)
})

// A unit raised to an exponent read at runtime, already checked; `|| 0` turns -0 into 0
const raiseUnit = (self: Unit, n: number): Unit => {
  const impl = self as UnitImpl
  const k = BigInt(Math.abs(n))
  const [numerator, denominator] = n < 0 ? [impl.denominator, impl.numerator] : [impl.numerator, impl.denominator]
  const dimension = withinDimension(() => powDimension(self.dimension, n))
  const scale = checkScale(n * self.scale) || 0
  if (impl.decimal) return uncheckedUnit(dimension, scale)
  // Bounded before the power is computed, by a lower bound on its bits: an integer of two or more at least doubles
  // with each power
  checkFactorBits((leastLog2(numerator) + leastLog2(denominator)) * Math.abs(n))
  return factoredUnit(dimension, scale, numerator ** k, denominator ** k)
}

// A dimension worked out for a unit: a dimension's exponent past the safe integers is the unit's error
const withinDimension = <A>(f: () => A): A => {
  try {
    return f()
  } catch (e) {
    if (Dimension.isDimensionError(e)) throw new QuantityError({ message: e.message })
    throw e
  }
}

// Dimension constructors on names and exponents this module has already checked, or read inside a Result
const dimensionNamed = Dimension.make as (name: string) => Dimension.Dimension
const powDimension = Dimension.pow as (self: Dimension.Dimension, n: number) => Dimension.Dimension

/**
 * Inverts a unit: the dimension is inverted and the scale negated.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const invertUnit = <A extends Exponents>(self: Unit<A>): Unit<Dimension.Invert<A>> => {
  const impl = self as unknown as UnitImpl
  if (impl.inverse === undefined) {
    const dimension = Dimension.invert(impl.dimension)
    const inverse = (impl.decimal
      ? uncheckedUnit(dimension, -impl.scale || 0)
      : factoredUnit(dimension, -impl.scale || 0, impl.denominator, impl.numerator)) as UnitImpl
    impl.inverse = inverse
    inverse.inverse = impl
  }
  return impl.inverse as any
}

/**
 * Divides one unit by another.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divideUnit: {
  <B extends Exponents>(that: Unit<B>): <A extends Exponents>(self: Unit<A>) => Unit<Dimension.Divide<A, B>>
  <A extends Exponents, B extends Exponents>(self: Unit<A>, that: Unit<B>): Unit<Dimension.Divide<A, B>>
} = dual(2, (self: Unit, that: Unit): Unit => multiplyUnit(self, invertUnit(that)))

/**
 * Provides structural equivalence for units: equal dimensions and scales.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const UnitEquivalence: Equ.Equivalence<Unit> = Equ.make((self, that) =>
  self.scale === that.scale && self.numerator === that.numerator && self.denominator === that.denominator &&
  (self.dimension === that.dimension || Dimension.Equivalence(self.dimension, that.dimension))
)

/**
 * Formats a unit as its dimension's normal form followed by `×10^scale` when
 * the scale is not `0`.
 *
 * **Details**
 *
 * The result is for display; `encode` writes text that `decode` reads
 * back through a vocabulary.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const formatUnit = (self: Unit): string => {
  const impl = self as UnitImpl
  if (impl.text !== undefined) return impl.text
  const dimension = Dimension.format(self.dimension)
  if (impl.decimal) return impl.text = self.scale === 0 ? dimension : `${dimension}×10^${self.scale}`
  // A factor that is a decimal is written as one: `m×1609.344`; else as a reduced fraction: `m·s^-1×5/18`
  if (impl.denominator === bigOne) {
    return impl.text = `${dimension}×${BigDecimal.format(BigDecimal.make(impl.numerator, -self.scale || 0))}`
  }
  let p = impl.numerator
  let q = impl.denominator
  if (self.scale >= 0) p *= bigTen ** BigInt(self.scale)
  else q *= bigTen ** BigInt(-self.scale)
  const g = gcd(p, q)
  return impl.text = `${dimension}×${p / g}/${q / g}`
}

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

const VocabularyTypeId = "~effect/Quantity/Vocabulary"

/**
 * The vocabulary that units are read and written with: base dimensions, each
 * with its symbols, and dimensionless symbols such as `%`.
 *
 * **Details**
 *
 * A vocabulary is made by `vocabulary`, or by `makeVocabulary` for a
 * definition known only at runtime; both reject inconsistent definitions, so
 * every `Vocabulary` value is consistent. `units` holds each symbol's unit and
 * each dimension's base unit, typed for a literal definition.
 *
 * @see {@link vocabulary} for the definition and its checks
 * @see {@link parseUnit} for the accepted syntax
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Vocabulary<Units extends UnitTable = any> extends Codec<Units, PlainMarks> {}

/**
 * The tokens of a vocabulary and their units.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type UnitTable = { readonly [token: string]: Unit }

/**
 * The base dimensions of a table of units: those its quantities are built
 * from.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type DimensionsOf<Units> = {
  [K in keyof Units]: Units[K] extends Unit<infer E> ? keyof E & string : never
}[keyof Units]

/**
 * How amounts are marked in text: the decimal and group separators, the
 * grouping, the space before or after the unit, where the unit goes, and how
 * negatives are written. An encoder and a decoder that agree on them can be
 * composed.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Marks {
  readonly decimal: "." | ","
  readonly group: typeof groupSeparators[number]
  readonly grouping: "thousands" | "indian"
  readonly space: typeof unitSeparators[number]
  readonly position: "after" | "before"
  readonly negative: "minus" | "parentheses"
}

/**
 * The marks of a vocabulary: `.` for decimals, no groups, a space, the unit
 * after the amount, a minus sign.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface PlainMarks extends Marks {
  readonly decimal: "."
  readonly group: ""
  readonly grouping: "thousands"
  readonly space: " "
  readonly position: "after"
  readonly negative: "minus"
}

declare const EncoderVariance: unique symbol
declare const DecoderVariance: unique symbol

/**
 * Writes quantities as text: `encode` with it. It writes any quantity built
 * from its dimensions `D`, so an encoder of more dimensions stands for one of
 * fewer: `Encoder` is contravariant in `D`. `Encoder`, that is
 * `Encoder<never>`, is the type of every encoder: dimensions known only at
 * runtime are `never`, and `encode` checks them when it runs.
 *
 * @see {@link encoder} for making one
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Encoder<D extends string = never, M extends Marks = any> extends Pipeable, Inspectable {
  readonly [VocabularyTypeId]: typeof VocabularyTypeId
  readonly [EncoderVariance]: { readonly _Dimensions: (_: D) => void; readonly _Marks: M }
}

/**
 * Reads quantities from text: `decode` with it. What it reads is built from
 * its units' dimensions, so a decoder of fewer units stands for one of more:
 * `Decoder` is covariant in its units.
 *
 * @see {@link decoder} for making one
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Decoder<Units extends UnitTable = UnitTable, M extends Marks = any> extends Pipeable, Inspectable {
  readonly [VocabularyTypeId]: typeof VocabularyTypeId
  readonly [DecoderVariance]: { readonly _Marks: M }
  readonly units: Units
}

/**
 * An encoder and a decoder of the same units and marks: what one writes, the
 * other reads back.
 *
 * @see {@link codec} for making one
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Codec<Units extends UnitTable = any, M extends Marks = any>
  extends Encoder<EncodedDimensions<Units>, M>, Decoder<Units, M>
{
  readonly dimensions: ReadonlyArray<string>
}

// The dimensions an encoder of these units writes: never, when they are known only at runtime
type EncodedDimensions<Units> = string extends keyof Units ? never : DimensionsOf<Units>

/**
 * The dimensions of what a decoder reads: built from its dimensions, with
 * exponents known only at runtime (some of them zero, so absent). `refine`
 * gives them their exact type.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type Decoded<Units> = string extends keyof Units ? Exponents
  : { readonly [K in DimensionsOf<Units>]: number }

/**
 * The definition of a vocabulary: each base dimension name, or derived
 * dimension in normal form, maps its symbols to their powers of ten or to
 * exact factors written as text; the key `"1"` holds dimensionless symbols.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface VocabularyDefinition {
  readonly [dimension: string]: { readonly [symbol: string]: number | string }
}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
interface Lexicon extends Omit<Vocabulary, "pipe"> {}

// The vocabulary's own representation: its tokens, its names for writing, and its parse caches
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
class Lexicon extends internal.Value {
  readonly dimensions: ReadonlyArray<string>
  readonly units: { readonly [token: string]: Unit }
  // Tokens to units: dimension names and symbols, which are distinct
  readonly tokens: ReadonlyMap<string, Unit>
  // Units to tokens for writing, symbols first
  readonly names: ReadonlyArray<readonly [string, Unit]>
  // Parse results by input, bounded, made on the first read: units and quantities are immutable, so they are shared
  parsedUnits: Map<string, Result.Result<Unit, QuantityError>> | undefined = undefined
  parsedQuantities: Map<string, Result.Result<Quantity, QuantityError>> | undefined = undefined
  // The texts last read and their results, in pairs: a small cache that needs no hashing
  recent: Array<unknown> | undefined = undefined
  // Tokens by their lower case, for codecs reading units in any case; made on first use
  folded: Map<string, Unit> | undefined = undefined
  // The powers of its symbols (`a^j`, `j` in ±1, ±2, ±3) by unit, for writing composite units; made on first use
  powers: Map<string, Array<readonly [string, number]>> | undefined = undefined
  // How numbers are written and read, and its pattern for amounts
  readonly notation: Notation
  readonly largestScale: number
  // Built on first use: a codec pays only for what it does
  pattern: RegExp | undefined = undefined
  writer: ((self: QuantityImpl) => string) | undefined = undefined
  // The interpreted writer, kept apart so that a compiled writer can fall back on it
  interpreted: ((self: QuantityImpl) => string) | undefined = undefined
  constructor(
    dimensions: ReadonlyArray<string>,
    tokens: ReadonlyMap<string, Unit>,
    names: ReadonlyArray<readonly [string, Unit]>,
    notation: Notation,
    // Shared with the vocabulary a codec derives from
    from?: Lexicon
  ) {
    super()
    this.dimensions = dimensions
    this.tokens = tokens
    this.names = names
    this.notation = notation
    if (from !== undefined) {
      this.units = from.units
      this.largestScale = from.largestScale
    } else {
      this.units = Object.fromEntries(tokens)
      let largest = 0
      for (const [, unit] of tokens) largest = Math.max(largest, Math.abs(unit.scale))
      this.largestScale = largest
    }
  }
  get [VocabularyTypeId](): typeof VocabularyTypeId {
    return VocabularyTypeId
  }
  override toString() {
    return `Vocabulary(${this.names.map(([name]) => name).join(", ")})`
  }
  toJSON() {
    return {
      _id: "Vocabulary",
      units: Object.fromEntries(this.names.map(([name, unit]) => [name, formatUnit(unit)]))
    }
  }
}

// The lexicon behind a vocabulary; refuses, clearly, a plain object passed by untyped code
const lexiconOf = (vocabulary: Encoder | Decoder): Lexicon =>
  vocabulary instanceof Lexicon ? vocabulary : invalid("expected a Vocabulary made by Quantity.vocabulary")

const parsedLimit = 1024

const cachedLength = 256

const unitsCache = (lexicon: Lexicon): Map<string, Result.Result<Unit, QuantityError>> =>
  lexicon.parsedUnits ??= new Map()

const quantitiesCache = (lexicon: Lexicon): Map<string, Result.Result<Quantity, QuantityError>> =>
  lexicon.parsedQuantities ??= new Map()

const dimensionlessKey = "1"

// A token of a vocabulary: a valid name that is not only digits, which digit groups would make ambiguous
// Characters of numbers and their layout: digits, signs, marks, parentheses, fraction characters, spaces; and the
// invisible ones (controls, formats such as a soft hyphen or a direction mark, variation selectors), which would let
// `m\u00ad` look like `m` yet read as another unit
const numberCharacters = /[\p{Nd}\p{No}\s.,'’+\-−–×()\p{Cc}\p{Cf}\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u

const numberLike = (symbol: string): boolean => numberCharacters.test(symbol)

const isToken = (name: string): boolean => Dimension.isValidName(name) && !/^\d+$/.test(name)

// The unit of a factor written `"1609.344"` or `"1/3"`; undefined when the text is not a positive one
const vocabularyFactor = (dimension: Dimension.Dimension, text: string): Unit | undefined => {
  const fraction = /^(\d{1,1000})\/(\d{1,1000})$/.exec(text)
  if (fraction !== null) {
    const n = BigInt(fraction[1])
    const d = BigInt(fraction[2])
    return n > BigInt(0) && d > BigInt(0) ? factoredUnit(dimension, 0, n, d) : undefined
  }
  const decimal = /^(\d{1,1000})(?:\.(\d{1,1000}))?$/.exec(text)
  if (decimal === null) return undefined
  const decimals = decimal[2] ?? ""
  const n = BigInt(decimal[1] + decimals)
  return n > BigInt(0) ? factoredUnit(dimension, -decimals.length, n, bigOne) : undefined
}

// A key naming a derived dimension in normal form, `m^3` or `kg·m·s^-2`, rather than a base dimension
const isDerivedKey = (name: string): boolean => name.includes("·") || name.includes("^")

const derivedDimension = (
  name: string,
  dimensions: ReadonlyArray<string>,
  fail: (message: string) => never
): Dimension.Dimension => {
  const parsed = Dimension.parse(name)
  if (Result.isFailure(parsed) || Dimension.format(parsed.success) !== name) {
    return fail(`the derived dimension ${JSON.stringify(name)} must be written in normal form`)
  }
  for (const [base] of parsed.success.exponents) {
    if (!dimensions.includes(base)) {
      fail(`the derived dimension ${JSON.stringify(name)} uses ${JSON.stringify(base)}, not a declared dimension`)
    }
  }
  return parsed.success
}

const buildVocabulary = (definition: VocabularyDefinition): Lexicon => {
  const fail = (message: string): never => invalid(`Invalid Vocabulary: ${message}`)
  if (typeof definition !== "object" || definition === null) fail("expected a record of dimensions")
  const entries = Object.entries(definition)
  const dimensions: Array<string> = []
  const tokens = new Map<string, Unit>()
  for (const [name] of entries) {
    if (name === dimensionlessKey || isDerivedKey(name)) continue
    if (!isToken(name)) fail(`invalid dimension name ${JSON.stringify(name)}`)
    // A dimension name is also its base unit's symbol: none reads as part of an amount
    if (numberLike(name)) {
      fail(`dimension name ${JSON.stringify(name)} holds a character of numbers or an invisible one`)
    }
    dimensions.push(name)
    tokens.set(name, uncheckedUnit(dimensionNamed(name), 0))
  }
  const names: Array<readonly [string, Unit]> = []
  for (const [name, symbols] of entries) {
    if (typeof symbols !== "object" || symbols === null) {
      fail(`dimension ${JSON.stringify(name)} must map its symbols to powers of ten or factors`)
    }
    const dimension = name === dimensionlessKey
      ? Dimension.dimensionless
      : isDerivedKey(name)
      ? derivedDimension(name, dimensions, fail)
      : dimensionNamed(name)
    for (const [symbol, scale] of Object.entries(symbols)) {
      const quoted = JSON.stringify(symbol)
      if (!isToken(symbol)) fail(`invalid symbol ${quoted}`)
      // Next to an amount, such a symbol reads as part of it: `5e3` for 5 of `e3`, `CO2 5` with the unit before
      if (numberLike(symbol)) {
        fail(`symbol ${quoted} holds a character of numbers or an invisible one: it would read as part of an amount`)
      }
      if (tokens.has(symbol)) {
        fail(
          dimensions.includes(symbol)
            ? `symbol ${quoted} is also a dimension name`
            : `symbol ${quoted} is defined twice`
        )
      }
      let unit: Unit
      if (typeof scale === "string") {
        const factor = vocabularyFactor(dimension, scale)
        if (factor === undefined) {
          fail(
            `the factor of ${quoted} must be a positive decimal or fraction such as "1609.344" or "1/3", received ${
              JSON.stringify(scale)
            }`
          )
        }
        unit = factor!
      } else {
        // A declared unit's factor is bounded as every unit's, its power of ten at four bits a digit
        if (!Number.isSafeInteger(scale) || Math.abs(scale) * 4 > maximumFactorBits) {
          fail(`the power of ten of ${quoted} must be an integer within ±${maximumFactorBits / 4}, received ${scale}`)
        }
        unit = uncheckedUnit(dimension, scale)
      }
      // Several symbols may name one unit: all are read, the first is written
      names.push([symbol, unit])
      tokens.set(symbol, unit)
    }
  }
  for (const name of dimensions) names.push([name, tokens.get(name)!])
  // The micro sign and the Greek mu are one prefix to readers: each spelling reads, the declared one is written
  for (const [symbol, unit] of names) {
    const other = symbol.includes("µ") ? symbol.replaceAll("µ", "μ") : symbol.replaceAll("μ", "µ")
    if (other !== symbol && !tokens.has(other)) tokens.set(other, unit)
  }
  return new Lexicon(dimensions, tokens, names, plain)
}

// Compile-time checks of a literal definition; wide types pass on to the runtime checks
type InvalidName<N> = N extends string ? string extends N ? never
  : N extends "" | `${string}${internal.Reserved}${string}` ? N
  : AllDigits<N> extends true ? N
  : never
  : never

type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"

// Only digits, as `/^\d+$/` reads them: such a name would read as an amount
type AllDigits<S extends string> = S extends `${infer C}${infer R}` ?
  C extends Digit ? R extends "" ? true : AllDigits<R>
  : false
  : false

// A key naming a derived dimension in normal form, and its dimension, read at compile time
type DerivedKey<K> = K extends `${string}${"·" | "^"}${string}` ? K : never

type ParseFactor<S extends string> = S extends `${infer N}^${infer E extends number}` ? { readonly [_ in N]: E }
  : { readonly [_ in S]: 1 }

type ParseDimension<S extends string> = S extends `${infer H}·${infer R}` ?
  Dimension.Multiply<ParseFactor<H>, ParseDimension<R>>
  : ParseFactor<S>

type FactorNames<S extends string> = S extends `${infer H}·${infer R}` ? FactorName<H> | FactorNames<R> : FactorName<S>

type FactorName<S extends string> = S extends `${infer N}^${string}` ? N : S

type BaseKeys<V> = Exclude<keyof V, typeof dimensionlessKey | DerivedKey<keyof V>> & string

type DimensionOfKey<K> = K extends typeof dimensionlessKey ? {}
  : K extends DerivedKey<K> ? ParseDimension<K & string>
  : { readonly [_ in K & string]: 1 }

// Base names used by derived keys but not declared
type Undeclared<V> = Exclude<FactorNames<DerivedKey<keyof V> & string>, BaseKeys<V>>

type Symbols<V> = { [K in keyof V]: keyof V[K] & string }[keyof V]

type Owners<V, S> = { [K in keyof V]: S extends keyof V[K] ? K : never }[keyof V]

type IsUnion<T, U = T> = T extends unknown ? [U] extends [T] ? false : true : never

type Repeated<V> = { [S in Symbols<V>]: true extends IsUnion<Owners<V, S>> ? S : never }[Symbols<V>]

type NotInteger<V> = {
  [K in keyof V]: {
    [S in keyof V[K]]: V[K][S] extends number
      ? `${V[K][S]}` extends `${string}.${string}` | `${string}e${string}` ? S & string
      : internal.TooLong<`${V[K][S]}`> extends true ? S & string
      : never
      : never
  }[keyof V[K]]
}[keyof V]

// A factor written as text: a positive decimal or fraction of digits
type IsFactor<S extends string> = S extends `${infer N}/${infer D}` ?
  [AllDigits<N>, AllDigits<D>] extends [true, true] ?
    D extends `${"0"}${string}` ? false : N extends `${"0"}${string}` ? false : true
  : false
  : S extends `${infer I}.${infer F}` ? [AllDigits<I>, AllDigits<F>] extends [true, true] ? true : false
  : AllDigits<S> extends true ? S extends `${"0"}${string}` ? false : true
  : false

type NotFactor<V> = {
  [K in keyof V]: {
    [S in keyof V[K]]: V[K][S] extends string ? string extends V[K][S] ? never
      : IsFactor<V[K][S]> extends true ? never
      : S & string
      : never
  }[keyof V[K]]
}[keyof V]

type Problem<K extends string, V> = [V] extends [never] ? unknown : { readonly [_ in K]: V }

/**
 * The compile-time checks `vocabulary` puts on a literal definition; each
 * problem shows as a required property naming it.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type VocabularyCheck<V> =
  & Problem<"invalid dimension name", InvalidName<Exclude<keyof V, typeof dimensionlessKey | DerivedKey<keyof V>>>>
  & Problem<"derived dimension using an undeclared dimension", Undeclared<V>>
  & Problem<"invalid symbol", InvalidName<Symbols<V>>>
  & Problem<"symbol defined twice", Repeated<V>>
  & Problem<"symbol is also a dimension name", Symbols<V> & keyof V>
  & Problem<"power of ten that is not an integer", NotInteger<V>>
  & Problem<"factor that is not a positive decimal or fraction", NotFactor<V>>

/**
 * The units of a literal definition: each symbol's and each dimension's base
 * unit, typed with its dimension.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type VocabularyUnits<V> =
  & {
    readonly [S in Symbols<V>]: Unit<DimensionOfKey<Owners<V, S>>>
  }
  & { readonly [K in BaseKeys<V>]: Unit<{ readonly [_ in K]: 1 }> }

/**
 * Checks whether a value is a `Vocabulary`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isVocabulary = (u: unknown): u is Vocabulary => hasProperty(u, VocabularyTypeId)

/**
 * Defines a vocabulary: each base dimension with its symbols and their
 * powers of ten or exact factors, and dimensionless symbols under `"1"`.
 *
 * **Details**
 *
 * A symbol sits under its dimension, so it cannot use an undeclared one, and
 * dimension names cannot repeat. For a literal definition, the remaining
 * inconsistencies do not compile: an invalid name, a symbol defined twice or
 * equal to a dimension name, or a power of ten that is not an integer. A
 * definition known only at runtime is checked when the vocabulary is made, by
 * `makeVocabulary`.
 *
 * A key is a base dimension, `"1"` for dimensionless symbols, or a derived
 * dimension in normal form whose names are declared base dimensions:
 * `"m^3": { L: "0.001" }`, `"kg·m·s^-2": { N: 0 }`, `"m·s^-1": { kmh: "5/18" }`.
 * Its symbols are units of that dimension, typed as such.
 *
 * A symbol maps to a power of ten of the base unit (`"k€": 3`), or to an
 * exact factor written as text, a positive decimal or fraction:
 * `mi: "1609.344"`, `h: "3600"`, `third: "1/3"`. A factor that is not a
 * positive decimal or fraction does not compile.
 *
 * Several symbols for one unit are aliases (`$` and `US$`): all are read,
 * and the first is written, unless a codec's `unit` choice names another.
 *
 * **Example** (Lengths and durations with factors)
 *
 * ```ts import.meta.vitest
 * import { Equal, Quantity } from "effect"
 *
 * const Travel = Quantity.vocabulary({ m: { km: 3, mi: "1609.344" }, s: { min: "60", h: "3600" } })
 *
 * Equal.equals(Quantity.decodeUnsafe("1 mi", Travel), Quantity.decodeUnsafe("1609.344 m", Travel)) // => true
 * Equal.equals(Quantity.decodeUnsafe("90 min", Travel), Quantity.decodeUnsafe("1.5 h", Travel)) // => true
 * ```
 *
 * **Example** (A billing vocabulary)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, Result } from "effect"
 *
 * const Billing = Quantity.vocabulary({
 *   EUR: { "€": 0, "k€": 3, "ct": -2 },
 *   seat: {},
 *   "1": { "%": -2, "bp": -4 }
 * })
 *
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("12.5"), Billing.units["k€"])
 * Quantity.encode(price, Billing) // => Result.succeed("12.5 k€")
 * Quantity.formatUnit(Billing.units.seat) // => "seat"
 * ```
 *
 * @see {@link makeVocabulary} for a definition known only at runtime
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const vocabulary = <const V extends VocabularyDefinition>(
  definition: V & VocabularyCheck<V>
): Vocabulary<VocabularyUnits<V>> => buildVocabulary(definition) as unknown as Vocabulary<VocabularyUnits<V>>

/**
 * Makes a vocabulary from a definition known only at runtime, failing with
 * `QuantityError` when it is inconsistent.
 *
 * **Details**
 *
 * Runs the checks `vocabulary` makes at compile time: valid names, no symbol
 * defined twice or equal to a dimension name, integer powers of ten,
 * positive factors, and derived dimensions in normal form over declared
 * names.
 *
 * **Example** (A vocabulary read from configuration)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const definition: Quantity.VocabularyDefinition = JSON.parse(`{ "EUR": { "€": 0, "k€": 1.5 } }`)
 * const result = Quantity.makeVocabulary(definition)
 * Result.isFailure(result) // => true
 * ```
 *
 * @see {@link vocabulary} for a literal definition, checked at compile time
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const makeVocabulary = (definition: VocabularyDefinition): Result.Result<Vocabulary<UnitTable>, QuantityError> =>
  attempt(() => buildVocabulary(definition) as unknown as Vocabulary<UnitTable>)

// The definition a lexicon was built from: its dimensions, then each symbol under its dimension
const definitionOf = (lexicon: Lexicon): { [dimension: string]: { [symbol: string]: number | string } } => {
  const definition: { [dimension: string]: { [symbol: string]: number | string } } = {}
  for (const dimension of lexicon.dimensions) definition[dimension] = {}
  for (const [token, unit] of lexicon.tokens) {
    if (lexicon.dimensions.includes(token)) continue
    const dimension = Dimension.isDimensionless(unit.dimension) ? dimensionlessKey : Dimension.format(unit.dimension) // Its exact factor: a power of ten as its exponent, any other as a reduced fraction (`3600`, `1609344/1000`)
    ;(definition[dimension] ??= {})[token] = (unit as UnitImpl).decimal ? unit.scale : factorText(unit)
  }
  return definition
}

// A unit's factor as a reduced fraction of integers, its power of ten included
const factorText = (unit: Unit): string => {
  let p = unit.numerator
  let q = unit.denominator
  if (unit.scale >= 0) p *= BigInt(10) ** BigInt(unit.scale)
  else q *= BigInt(10) ** BigInt(-unit.scale)
  let a = p
  let b = q
  while (b !== BigInt(0)) [a, b] = [b, a % b]
  return q / a === BigInt(1) ? `${p / a}` : `${p / a}/${q / a}`
}

const sameNotation = (x: Notation, y: Notation): boolean =>
  x === y || (
    x.decimal === y.decimal && x.group === y.group && x.grouping === y.grouping && x.space === y.space &&
    x.position === y.position && x.negative === y.negative && x.fractions === y.fractions &&
    sameOptions(x.precision, y.precision) && sameOptions(x.unit, y.unit) && sameOptions(x.read, y.read)
  )

// Options compared by their own fields, whatever their order; undefined fields are as absent ones
const sameOptions = (x: unknown, y: unknown): boolean => {
  if (x === y) return true
  if (typeof x !== "object" || typeof y !== "object" || x === null || y === null) return false
  const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined)
  const kx = keys(x)
  if (kx.length !== keys(y).length) return false
  return kx.every((k) =>
    Object.hasOwn(y, k) && sameOptions((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k])
  )
}

// Tokens of different units that differ only by letter case: a codec reading in any case cannot tell them apart
// A symbol's case-folded key: upper then lower case, so that every symbol of one capital (`ς` and `σ` of `Σ`, `ß`
// and `ss` of `SS`, `ı` and `i` of `I`) folds alike, and reading any of them is seen as ambiguous
const caseKey = (token: string): string => token.toUpperCase().toLowerCase()

const caseCollision = (tokens: ReadonlyMap<string, Unit>): string | undefined => {
  const seen = new Map<string, readonly [string, Unit]>()
  for (const [token, unit] of tokens) {
    const key = caseKey(token)
    const other = seen.get(key)
    if (other !== undefined && other[1] !== unit && !UnitEquivalence(other[1], unit)) {
      return `${JSON.stringify(other[0])} and ${JSON.stringify(token)} differ only by case`
    }
    if (other === undefined) seen.set(key, [token, unit])
  }
  return undefined
}

const mergeLexicons = (self: Lexicon, that: Lexicon): Lexicon => {
  const fail = (message: string): never => invalid(`Invalid Vocabulary: ${message}`)
  // The one conflict rebuilding would hide: a symbol naming two units
  for (const [token, unit] of that.tokens) {
    const other = self.tokens.get(token)
    if (other !== undefined && other !== unit && !UnitEquivalence(other, unit)) {
      fail(`symbol ${JSON.stringify(token)} names ${formatUnit(other)} and ${formatUnit(unit)}`)
    }
  }
  // Both write a unit: with the same symbol, else the result would depend on the order of the merge
  // Units keyed by their canonical text: equal units need not be one object once interning stops
  const written = (lexicon: Lexicon): Map<string, string> => {
    const firsts = new Map<string, string>()
    for (const [name, unit] of lexicon.names) {
      const key = formatUnit(unit)
      if (!firsts.has(key)) firsts.set(key, name)
    }
    return firsts
  }
  const ours = written(self)
  for (const [unit, name] of written(that)) {
    const own = ours.get(unit)
    if (own !== undefined && own !== name) {
      fail(`${JSON.stringify(own)} and ${JSON.stringify(name)} both write ${unit}`)
    }
  }
  const notation = sameNotation(self.notation, plain)
    ? that.notation
    : sameNotation(that.notation, plain) || sameNotation(self.notation, that.notation)
    ? self.notation
    : fail("the two codecs write numbers differently")
  const definition = definitionOf(self)
  for (const [dimension, symbols] of Object.entries(definitionOf(that))) {
    definition[dimension] = { ...definition[dimension], ...symbols }
  }
  // Every other rule (aliases, symbols named as dimensions) is checked as for any definition
  const merged = buildVocabulary(definition)
  const collision = notation.read.anyCase ? caseCollision(merged.tokens) : undefined
  if (collision !== undefined) fail(`units are read in any case, but ${collision}`)
  return notation === plain ? merged : new Lexicon(merged.dimensions, merged.tokens, merged.names, notation, merged)
}

// Symbols both literal vocabularies type, with units of different dimensions; runtime ones are checked at runtime
type Conflicts<A, B> = string extends keyof A ? never : string extends keyof B ? never : {
  [K in keyof A & keyof B]: [A[K]] extends [B[K]] ? [B[K]] extends [A[K]] ? never : K : K
}[keyof A & keyof B]

/**
 * Unites two vocabularies, or codecs, never resolving a conflict silently.
 *
 * **When to use**
 *
 * Use to compose vocabularies defined apart, such as a finance one and a
 * physics one.
 *
 * **Details**
 *
 * The result reads and writes the tokens of both. A symbol defined by both
 * must name the same unit, and the result must be a consistent vocabulary:
 * otherwise `merge` fails, naming the conflict. A codec's notation is kept;
 * two codecs with different notations conflict. Merging is commutative,
 * associative, and idempotent, and the empty vocabulary is its identity.
 *
 * **Gotchas**
 *
 * Spreading two definitions, `{ ...a, ...b }`, is not a merge: the last
 * dimension's symbols replace the first's, silently.
 *
 * **Example** (Composing vocabularies)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const Finance = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
 * const Physics = Quantity.vocabulary({ m: { km: 3 } })
 * const Both = Result.getOrThrow(Quantity.merge(Finance, Physics))
 * const price = Quantity.decodeUnsafe("2 k€/km", Both)
 *
 * Quantity.format(price) // => "2 EUR·m^-1"
 * Result.isFailure(Quantity.merge(Finance, Quantity.vocabulary({ EUR: { "k€": 6 } }))) // => true
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.2.1
 */
export const merge: {
  <B extends UnitTable, MB extends Marks>(
    that: Codec<B, MB>
  ): <A extends UnitTable, MA extends Marks>(
    self: Codec<A, MA> & Problem<"symbols of other dimensions", Conflicts<A, B>> & MarksConflict<MA, MB>
  ) => Result.Result<Codec<A & B, MergedMarks<MA, MB>>, QuantityError>
  <A extends UnitTable, MA extends Marks, B extends UnitTable, MB extends Marks>(
    self: Codec<A, MA>,
    that: Codec<B, MB> & Problem<"symbols of other dimensions", Conflicts<A, B>> & MarksConflict<MA, MB>
  ): Result.Result<Codec<A & B, MergedMarks<MA, MB>>, QuantityError>
} = dual(
  2,
  (self: Codec, that: Codec): Result.Result<Codec, QuantityError> =>
    attempt(() => mergeLexicons(lexiconOf(self), lexiconOf(that)) as unknown as Codec)
)

// The marks of a merge: those of a side that is not plain, else plain
type MergedMarks<MA extends Marks, MB extends Marks> = [MA] extends [PlainMarks] ? MB : MA

// Two codecs that write numbers differently cannot be merged: known at compile time when both marks are
type MarksConflict<MA extends Marks, MB extends Marks> = Marks extends MA ? unknown
  : Marks extends MB ? unknown
  : [MA] extends [PlainMarks] ? unknown
  : [MB] extends [PlainMarks] ? unknown
  : Problem<
    "the two codecs write numbers differently",
    { [K in keyof Marks]: [MA[K]] extends [MB[K]] ? [MB[K]] extends [MA[K]] ? never : K : K }[keyof Marks]
  >

// ---------------------------------------------------------------------------
// Codecs: notations, precision and reading options
// ---------------------------------------------------------------------------

const spaceSeparators = [" ", "\u00A0", "\u202F", "\u2009"] as const

const groupSeparators = ["", ...spaceSeparators, ".", ",", "'", "’"] as const

const unitSeparators = ["", " ", "\u00A0", "\u202F"] as const

const roundingModes: ReadonlyArray<BigDecimal.RoundingMode> = [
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

/**
 * How a codec writes and reads quantities; every field is optional.
 *
 * **Details**
 *
 * - `decimal`: the decimal separator, `"."` (the default) or `","`.
 * - `group`: the separator of digit groups, none by default.
 * - `grouping`: `"thousands"` (the default), groups of three digits, or
 *   `"indian"`, three digits then groups of two (`12,34,567`). Reading accepts
 *   any space for a space, and `'` or `’` for an apostrophe.
 * - `space`: what separates the amount from its unit, `" "` by default.
 * - `position`: where the unit goes, `"after"` the amount (the default) or
 *   `"before"` it (`€12.50`, `-€12.50`). With no space, a unit ending with a
 *   digit (`m^2`) cannot be written before: `encode` fails.
 * - `negative`: how negative amounts are written: `"minus"` (the default) or
 *   `"parentheses"`, as accountants do (`(12.50 €)`).
 * - `precision`: when set, writing rounds to `scale` decimal places by
 *   `mode`, then keeps at least `minimum` of them (all, by default); one
 *   precision for every dimension, or one per dimension, keyed as in `unit`.
 *   Dimensions without one are written exactly.
 * - `unit`: which unit to write in: `"as-is"` (the default), `"compact"`
 *   (as `toCompact`), `"base"` (the dimension's base unit), or a unit to
 *   prefer per dimension, a symbol or symbols combined, such as
 *   `{ EUR: "k€", "m·s^-1": "km/h" }`. As it is, a unit the vocabulary has
 *   no symbol for is written as a power, product or quotient of its symbols
 *   when one is exact (`5 km/h^2`, `3 km^2`, `2.5 mol/L`), the plainest
 *   first; a coherent unit keeps its dimension's normal form (`m·s^-2`).
 * - `fractions`: an amount with no finite decimal in the unit written, and
 *   no precision to round it, is written as an exact fraction of integers
 *   (`1/60 h`, `-5/18 m/s`) rather than failing; the codec reads such
 *   fractions back. Off by default: writing then fails rather than round.
 *
 * **Example** (Minutes written in hours, exactly)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const Time = Quantity.vocabulary({ s: { min: "60", h: "3600" } })
 * const minute = Quantity.decodeUnsafe("1 min", Time)
 *
 * Result.isFailure(Quantity.encode(minute, Quantity.codec(Time, { unit: { s: "h" } }))) // => true
 * Quantity.encode(minute, Quantity.codec(Time, { unit: { s: "h" }, fractions: true })) // => Result.succeed("1/60 h")
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface CodecOptions<Units = UnitTable> {
  readonly decimal?: "." | "," | undefined
  readonly group?: typeof groupSeparators[number] | undefined
  readonly grouping?: "thousands" | "indian" | undefined
  readonly space?: typeof unitSeparators[number] | undefined
  readonly position?: "after" | "before" | undefined
  readonly negative?: "minus" | "parentheses" | undefined
  readonly precision?: Precision | { readonly [dimension: string]: Precision } | undefined
  readonly unit?: "as-is" | "compact" | "base" | { readonly [dimension: string]: keyof Units & string } | undefined
  readonly fractions?: boolean | undefined
  readonly read?: ReadOptions | undefined
}

/**
 * The options of an encoder: a codec's options but `read`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type EncoderOptions<Units = UnitTable> = Omit<CodecOptions<Units>, "read">

/**
 * The options of a decoder: the marks it reads, and `read`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type DecoderOptions = Pick<CodecOptions, keyof Marks | "read">

/**
 * Which forms a codec reads besides the one it writes, and the bounds it
 * reads within; every field is optional, defaulting to `readings.lenient`.
 *
 * **Details**
 *
 * - `scientific`: `5e10`, `5E-2`.
 * - `timesTen`: `1.5×10^3`, `1.5×10³`, also with `·` or `*`.
 * - `plus`: a leading `+`, also in exponents.
 * - `unicodeMinus`: the minus sign `−` (U+2212) for `-`.
 * - `bareFraction`: `.5` without its leading zero.
 * - `trailingPoint`: `5.` with nothing after the decimal separator.
 * - `leadingZeros`: `007`.
 * - `extraSpace`: spaces and tabs around the text and repeated between
 *   amount and unit.
 * - `attachedUnit`: a unit with no space before it, `5€`, when the codec
 *   writes one.
 * - `lookalikes`: any space for a space group separator, `’` for `'`, and
 *   the reverse; an en dash `–` for a minus sign.
 * - `ungrouped`: integer digits without group separators when the codec
 *   groups them.
 * - `unitless`: an amount alone, read as dimensionless.
 * - `unitBefore`: a unit before the amount, `€12.50`, `€ 12.50`, `-€12.50`,
 *   besides after it; always read when the codec writes it there.
 * - `parentheses`: a negative amount in parentheses, around the amount or the
 *   whole text, `(12.50) €`, `(€12.50)`; always read when the codec writes
 *   negatives so. Off in both predefined readings, since it changes the sign.
 * - `anyCase`: units in any letter case, `12 eur` for `12 EUR`. A vocabulary
 *   where two units differ only by case, as `m` and `M`, cannot have it:
 *   `makeCodec` fails. Built by `codec` or `decoder`, a codec of a vocabulary
 *   with any two symbols differing only by case does not compile, even of one
 *   unit, as `L` and `l`: types cannot tell. Off in both predefined readings.
 * - `compound`: an amount in parts of one dimension, units decreasing,
 *   `1 km 200 m`, `5 ft 10 in`, read as their exact sum, in the last unit when
 *   the other parts convert into it exactly (else in one that holds the sum
 *   exactly); a sign only before the first part. Off in both predefined
 *   readings.
 * - `fractions`: an amount written as a fraction of integers, `1/60 h`,
 *   read exactly as `1` of the unit divided by `60`, also as a mixed number
 *   (`1 1/2 h`) or with a fraction character (`½ h`, `1½ h`); always read
 *   when the codec writes fractions. Off in both predefined readings.
 * - `spaceProduct`: a space between units as their product, as the SI
 *   allows: `9.81 m s^-2`, `5 kW h`. Off in both predefined readings, since
 *   it also reads a repeated symbol (`5 € €`) as a product.
 * - `excessDecimals`: what to do with more decimals than the codec's
 *   precision writes for the dimension, in the unit written: `"keep"` them
 *   (exact, the default), `"reject"` the text, or `"round"` them by the
 *   precision's mode.
 * - `maximumExponent`: the largest exponent, in absolute value, read in
 *   `e` or `×10` form; larger ones fail rather than build huge numbers.
 * - `maximumLength`: the longest text read, in characters.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface ReadOptions {
  readonly excessDecimals?: "keep" | "reject" | "round" | undefined
  readonly scientific?: boolean | undefined
  readonly timesTen?: boolean | undefined
  readonly plus?: boolean | undefined
  readonly unicodeMinus?: boolean | undefined
  readonly bareFraction?: boolean | undefined
  readonly trailingPoint?: boolean | undefined
  readonly leadingZeros?: boolean | undefined
  readonly extraSpace?: boolean | undefined
  readonly attachedUnit?: boolean | undefined
  readonly lookalikes?: boolean | undefined
  readonly ungrouped?: boolean | undefined
  readonly unitless?: boolean | undefined
  readonly unitBefore?: boolean | undefined
  readonly parentheses?: boolean | undefined
  readonly anyCase?: boolean | undefined
  readonly compound?: boolean | undefined
  readonly fractions?: boolean | undefined
  readonly spaceProduct?: boolean | undefined
  readonly maximumExponent?: number | undefined
  readonly maximumLength?: number | undefined
}

/**
 * How many decimals a codec writes: rounded to `scale` places by `mode`,
 * then trailing zeros dropped down to `minimum` places (none dropped by
 * default).
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Precision extends Rounding {
  readonly minimum?: number | undefined
}

type Reading = { readonly [K in keyof ReadOptions]-?: Exclude<ReadOptions[K], undefined> }

/**
 * Predefined reading options: `lenient`, the default, reads what people
 * type; `strict` reads only what the codec writes, refusing excess
 * decimals. Both bound exponents to
 * 10000 and texts to 12000 characters: an amount of ten thousand digits
 * reads.
 *
 * **Example** (Reading only the written form)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const Billing = Quantity.vocabulary({ EUR: { "€": 0 } })
 * const strict = Quantity.codec(Billing, { read: Quantity.readings.strict })
 *
 * Result.isSuccess(Quantity.decode("5 €", strict)) // => true
 * Result.isSuccess(Quantity.decode("5e3 €", strict)) // => false
 * Result.isSuccess(Quantity.decode(" 5€", strict)) // => false
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export const readings: {
  readonly lenient: Reading & { readonly maximumExponent: 10000; readonly maximumLength: 12000 }
  readonly strict: Reading & { readonly maximumExponent: 10000; readonly maximumLength: 12000 }
} = {
  lenient: {
    excessDecimals: "keep",
    scientific: true,
    timesTen: true,
    plus: true,
    unicodeMinus: true,
    bareFraction: true,
    trailingPoint: false,
    leadingZeros: true,
    extraSpace: true,
    attachedUnit: true,
    lookalikes: true,
    ungrouped: true,
    unitless: true,
    unitBefore: true,
    parentheses: false,
    anyCase: false,
    compound: false,
    fractions: false,
    spaceProduct: false,
    maximumExponent: 10000,
    maximumLength: 12000
  },
  strict: {
    excessDecimals: "reject",
    scientific: false,
    timesTen: false,
    plus: false,
    unicodeMinus: false,
    bareFraction: false,
    trailingPoint: false,
    leadingZeros: false,
    extraSpace: false,
    attachedUnit: false,
    lookalikes: false,
    ungrouped: false,
    unitless: true,
    unitBefore: false,
    parentheses: false,
    anyCase: false,
    compound: false,
    fractions: false,
    spaceProduct: false,
    maximumExponent: 10000,
    maximumLength: 12000
  }
}

/**
 * Predefined notations, to use as codec options or to extend with custom
 * ones such as a `precision`.
 *
 * **Details**
 *
 * - `en`: `1,234,567.5`
 * - `fr`: `1 234 567,5`, grouped with a narrow no-break space
 * - `de`: `1.234.567,5`
 * - `ch`: `1'234'567.5`
 * - `si`: `1 234 567.5`, grouped with a thin space, as the SI recommends
 * - `in`: `12,34,567.5`, Indian grouping
 *
 * **Gotchas**
 *
 * The same text can mean different amounts in different notations: `5,000`
 * is five thousand in `en` and five in `fr` or `de`; `5.000` is five in `en`
 * and five thousand in `de`. A codec reads its own notation, so read text
 * with the notation it was written in; when that is unknown, the text is
 * ambiguous and no reader can settle it.
 *
 * **Example** (French amounts, to the cent)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, Result } from "effect"
 *
 * const Billing = Quantity.vocabulary({ EUR: { "€": 0 } })
 * const invoice = Quantity.codec(Billing, { ...Quantity.notations.fr, precision: { scale: 2, mode: "half-even" } })
 * const total = Quantity.make(BigDecimal.fromStringUnsafe("1234.5"), Billing.units["€"])
 *
 * Quantity.encode(total, invoice) // => Result.succeed("1\u202F234,50 €")
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export const notations = {
  en: { decimal: ".", group: "," },
  fr: { decimal: ",", group: "\u202F" },
  de: { decimal: ",", group: "." },
  ch: { decimal: ".", group: "'" },
  si: { decimal: ".", group: "\u2009" },
  in: { decimal: ".", group: ",", grouping: "indian" }
} as const satisfies { readonly [name: string]: CodecOptions }

/** @internal */
export interface Notation {
  readonly decimal: "." | ","
  readonly group: string
  readonly grouping: "thousands" | "indian"
  readonly space: string
  readonly position: "after" | "before"
  readonly negative: "minus" | "parentheses"
  readonly precision: Precision | { readonly [dimension: string]: Precision } | undefined
  readonly unit: "as-is" | "compact" | "base" | { readonly [dimension: string]: string }
  readonly fractions: boolean
  readonly read: Reading
}

const plain: Notation = {
  decimal: ".",
  group: "",
  grouping: "thousands",
  space: " ",
  position: "after",
  negative: "minus",
  precision: undefined,
  unit: "as-is",
  fractions: false,
  read: readings.lenient
}

const isPrecision = (value: unknown): value is Precision =>
  typeof value === "object" && value !== null && typeof (value as Precision).mode === "string"

const dimensionKey = (dimension: Dimension.Dimension): string =>
  Dimension.isDimensionless(dimension) ? dimensionlessKey : Dimension.format(dimension)

// The precision a notation writes a dimension with, if any
const precisionFor = (notation: Notation, dimension: Dimension.Dimension): Precision | undefined => {
  const precision = notation.precision
  if (precision === undefined || isPrecision(precision)) return precision
  const key = dimensionKey(dimension)
  return Object.hasOwn(precision, key) ? precision[key] : undefined
}

// The fields that are set, so that an explicit `undefined` keeps the default
const definedOf = <A extends object>(options: A): Partial<A> =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as Partial<A>

const buildCodec = (lexicon: Lexicon, options: CodecOptions): Lexicon => {
  const fail = (message: string): never => invalid(`Invalid Codec: ${message}`)
  // A codec refined: its own notation is the base, each option given replaces its field
  const base = lexicon.notation
  const notation: Notation = {
    decimal: options.decimal ?? base.decimal,
    group: options.group ?? base.group,
    grouping: options.grouping ?? base.grouping,
    space: options.space ?? base.space,
    position: options.position ?? base.position,
    negative: options.negative ?? base.negative,
    precision: options.precision ?? base.precision,
    unit: options.unit ?? base.unit,
    fractions: options.fractions ?? base.fractions,
    read: { ...base.read, ...definedOf(options.read ?? {}) } as Reading
  }
  if (typeof notation.fractions !== "boolean") fail(`invalid fractions ${JSON.stringify(notation.fractions)}`)
  for (const [key, value] of Object.entries(notation.read)) {
    const bound = key === "maximumExponent" || key === "maximumLength"
    if (!(key in readings.lenient)) fail(`unknown reading option ${JSON.stringify(key)}`)
    if (
      key === "excessDecimals"
        ? value !== "keep" && value !== "reject" && value !== "round"
        : bound
        ? !(Number.isSafeInteger(value) && (value as number) >= 0)
        : typeof value !== "boolean"
    ) {
      fail(`invalid reading option ${key}: ${JSON.stringify(value)}`)
    }
  }
  if (notation.decimal !== "." && notation.decimal !== ",") {
    fail(`invalid decimal separator ${JSON.stringify(notation.decimal)}`)
  }
  if (!(groupSeparators as ReadonlyArray<string>).includes(notation.group)) {
    fail(`invalid group separator ${JSON.stringify(notation.group)}`)
  }
  if (notation.grouping !== "thousands" && notation.grouping !== "indian") {
    fail(`invalid grouping ${JSON.stringify(notation.grouping)}`)
  }
  if (notation.position !== "after" && notation.position !== "before") {
    fail(`invalid position ${JSON.stringify(notation.position)}`)
  }
  if (notation.negative !== "minus" && notation.negative !== "parentheses") {
    fail(`invalid negative ${JSON.stringify(notation.negative)}`)
  }
  if (notation.group === notation.decimal) {
    fail(`the group and decimal separators are both ${JSON.stringify(notation.decimal)}`)
  }
  if (!(unitSeparators as ReadonlyArray<string>).includes(notation.space)) {
    fail(`invalid space ${JSON.stringify(notation.space)}`)
  }
  const checkPrecision = (precision: Precision): void => {
    if (!Number.isSafeInteger(precision.scale)) fail(`invalid precision scale ${precision.scale}`)
    if (!roundingModes.includes(precision.mode)) fail(`invalid rounding mode ${JSON.stringify(precision.mode)}`)
    const minimum = precision.minimum
    if (minimum !== undefined && !(Number.isSafeInteger(minimum) && minimum <= precision.scale)) {
      fail(`the minimum number of decimals ${minimum} must be an integer of at most ${precision.scale}`)
    }
    // A compact unit holds an amount of at least one: rounded to tens or coarser it may become zero, written in the
    // base unit, where it is no longer zero: no unit would write the value the same way twice
    if (notation.unit === "compact" && precision.scale < 0) {
      fail(`a compact unit rounds to whole units or finer, not to a precision of scale ${precision.scale}`)
    }
  }
  const precision = notation.precision
  if (isPrecision(precision)) checkPrecision(precision)
  else if (precision !== undefined) {
    for (const [key, value] of Object.entries(precision)) {
      // Keys are written as dimensions are, so that writing finds them
      const parsed = key === dimensionlessKey ? undefined : Dimension.parse(key)
      if (parsed !== undefined && (Result.isFailure(parsed) || Dimension.format(parsed.success) !== key)) {
        fail(`invalid dimension ${JSON.stringify(key)} in precision`)
      }
      if (!isPrecision(value)) fail(`invalid precision for ${JSON.stringify(key)}`)
      checkPrecision(value)
    }
  }
  const unit = notation.unit
  if (typeof unit === "object") {
    for (const [dimension, token] of Object.entries(unit)) {
      // Written next to the amount, a unit starting like a number reads as more of it (`5 1/s`, `51/s`)
      if (/^[\p{Nd}\p{No}+\-−–.,'’()]/u.test(token)) {
        fail(`the unit ${JSON.stringify(token)} starts like a number; write it with negative powers (\`s^-1\`)`)
      }
      const preferred = namedUnit(lexicon, token)
      if (preferred === undefined) fail(`unknown unit ${JSON.stringify(token)}`)
      // a dimension in its normal form (`m·s^-1`), as units are keyed when written
      const parsed = dimension === dimensionlessKey ? undefined : Dimension.parse(dimension)
      if (parsed !== undefined && (Result.isFailure(parsed) || Dimension.format(parsed.success) !== dimension)) {
        fail(`invalid dimension ${JSON.stringify(dimension)} in unit`)
      }
      const expected = parsed === undefined
        ? Dimension.dimensionless
        : (parsed as Result.Success<Dimension.Dimension, unknown>).success
      if (!Dimension.Equivalence(preferred!.dimension, expected)) {
        fail(`${JSON.stringify(token)} is not a unit of ${JSON.stringify(dimension)}`)
      }
    }
  } else if (unit !== "as-is" && unit !== "compact" && unit !== "base") {
    fail(`invalid unit choice ${JSON.stringify(unit)}`)
  }
  const collision = notation.read.anyCase ? caseCollision(lexicon.tokens) : undefined
  if (collision !== undefined) fail(`units are read in any case, but ${collision}`)
  return new Lexicon(lexicon.dimensions, lexicon.tokens, lexicon.names, notation, lexicon)
}

type Decimal<O> = O extends { readonly decimal: infer D } ? D : "."

// The marks a codec has once options are applied to those of its base
type MarksOf<M extends Marks, O> = {
  readonly [K in keyof Marks]: K extends keyof O ? [Exclude<O[K], undefined>] extends [never] ? M[K]
    : Exclude<O[K], undefined> & Marks[K]
    : M[K]
}

// A number option that may not be valid: known only at runtime, or a literal that is negative or not an integer
type NotNatural<N> = N extends number ? number extends N ? "known only at runtime"
  : `${N}` extends `-${string}` | `${string}.${string}` | `${string}e${string}` ? "not a non-negative integer"
  : never
  : never
type NotInteger_<N> = N extends number ? number extends N ? "known only at runtime"
  : `${N}` extends `${string}.${string}` | `${string}e${string}` ? "not an integer"
  : never
  : never
type BadPrecision<P> = P extends { readonly mode: unknown } ?
    | NotInteger_<P extends { readonly scale: infer S } ? S : never>
    | NotNatural<P extends { readonly minimum: infer M } ? M : never>
    | (P extends { readonly scale: infer S extends number; readonly minimum: infer M extends number } ?
      AtMost<M, S> extends true ? never : "a minimum above the scale"
      : never)
  : { [K in keyof P]: BadPrecision<P[K]> }[keyof P]

// Whether a natural literal is at most an integer literal, counted up to 64
type Count<N extends number, T extends Array<0> = []> = T["length"] extends N ? T
  : T["length"] extends 64 ? never
  : Count<N, [...T, 0]>
type AtMost<M extends number, S extends number> = `${S}` extends `-${string}` ? false
  : [Count<S>] extends [never] ? false
  : Count<S> extends [...Count<M>, ...Array<0>] ? true
  : false

// What `precision` and `unit` say of dimensions must be about the vocabulary's: checked against its units
// Symbols that differ only by letter case: a codec reading units in any case could not tell them apart
type CaseCollisions<Units> = {
  [K in keyof Units & string]: {
    [J in Exclude<keyof Units & string, K>]: Lowercase<J> extends Lowercase<K> ? K : never
  }[
    Exclude<keyof Units & string, K>
  ]
}[keyof Units & string]

type UnitsCheck<Units, O> =
  & Problem<
    "symbols differ only by case: build a codec reading units in any case with makeCodec",
    O extends { readonly read: { readonly anyCase: true } } ? CaseCollisions<Units> : never
  >
  & Problem<
    "preferred unit of another dimension",
    O extends { readonly unit: infer P } ? P extends string ? never : MismatchedPreferences<Units, P> : never
  >
  & Problem<
    "precision for a dimension not of the vocabulary: build the codec with makeCodec",
    O extends { readonly precision: infer P } ? P extends { readonly mode: unknown } | undefined ? never
      : Exclude<keyof P, DimensionsOf<Units> | typeof dimensionlessKey>
      : never
  >

type MismatchedPreferences<Units, P> = {
  [K in keyof P]: P[K] extends keyof Units
    ? Units[P[K]] extends Unit<infer E> ? K extends typeof dimensionlessKey ? {} extends E ? never : K
      : E extends { readonly [_ in K & string]: 1 } ? keyof E extends K ? never : K
      : K
    : K
    : K
}[keyof P]

/**
 * The compile-time checks `codec`, `encoder` and `decoder` put on their
 * options, so that they cannot fail at runtime; each problem shows as a
 * required property naming it. Options known only at runtime go through
 * `makeCodec`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type CodecCheck<Units, O> =
  & Problem<
    "group and decimal separators are the same",
    O extends { readonly group: infer G } ? Extract<G, Decimal<O>> : never
  >
  & Problem<
    "precision: build the codec with makeCodec",
    O extends { readonly precision: infer P } ? BadPrecision<Exclude<P, undefined>> : never
  >
  & Problem<
    "reading bound: build the codec with makeCodec",
    O extends { readonly read: infer R } ?
        | NotNatural<R extends { readonly maximumExponent: infer N } ? N : never>
        | NotNatural<R extends { readonly maximumLength: infer N } ? N : never>
      : never
  >
  & Problem<
    "unknown reading options",
    O extends { readonly read: infer R } ? Exclude<keyof R, keyof ReadOptions> : never
  >
  & ([Units] extends [UnitTable] ? string extends keyof Units ? unknown : UnitsCheck<Units, O> : unknown)

/**
 * Derives a codec from a vocabulary or a codec: the same units, written and
 * read with its own separators, precision, and choice of unit.
 *
 * **Details**
 *
 * Options given replace those of the base, the others are kept. A vocabulary
 * is itself a codec, with plain marks; `encode`, `decode`, and
 * `Schema.QuantityFromString` take any codec. Reading
 * is exact and accepts the variants a person types: any space as a space
 * separator, `'` or `’`, the signs `-`, `−`, and `+`, exponents written `e3`,
 * `×10^3`, or `×10³`, extra spaces, and a unit written without a space.
 * Digit groups must be of three digits after the first; the other
 * convention's separators are rejected rather than guessed.
 *
 * **Gotchas**
 *
 * With a `precision`, writing rounds, so reading back gives the rounded
 * value. Options that could be inconsistent, known only at runtime, do not
 * compile: `makeCodec` takes them.
 *
 * Given an encoder and a decoder, `codec` pairs them: it writes as the
 * encoder and reads as the decoder. They must have the same marks, known at
 * compile time, and the decoder must read every dimension the encoder
 * writes; otherwise the call does not compile.
 *
 * **Example** (Amounts as written in France)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, Result } from "effect"
 *
 * const Billing = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
 * const invoice = Quantity.codec(Billing, {
 *   decimal: ",",
 *   group: " ",
 *   precision: { scale: 2, mode: "half-even" }
 * })
 *
 * const total = Quantity.make(BigDecimal.fromStringUnsafe("1234.5"), Billing.units["€"])
 * Quantity.encode(total, invoice) // => Result.succeed("1 234,50 €")
 * Quantity.decodeUnsafe("1 234,5 €", invoice).amount // => BigDecimal.fromStringUnsafe("1234.5")
 * ```
 *
 * @see {@link CodecOptions} for the options
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const codec: {
  <D extends string, Units extends UnitTable, ME extends Marks, MD extends Marks>(
    encoder: Encoder<D, ME>,
    decoder: Decoder<Units, MD> & Pairable<D, DimensionsOf<Units>, ME, MD>
  ): Codec<Units, ME>
  <const O extends CodecOptions<any>>(
    options: O & CodecCheck<UnitTable, O>
  ): <Units extends UnitTable, M extends Marks>(
    base: Codec<Units, M> & UnitsCheck<Units, O>
  ) => Codec<Units, MarksOf<M, O>>
  <Units extends UnitTable, M extends Marks, const O extends CodecOptions<Units>>(
    base: Codec<Units, M>,
    options: O & CodecCheck<Units, O>
  ): Codec<Units, MarksOf<M, O>>
} = dual(
  (args) => isVocabulary(args[0]),
  (base: Codec, options: CodecOptions | Decoder): Codec =>
    (isVocabulary(options)
      ? pairLexicons(lexiconOf(base), lexiconOf(options))
      : buildCodec(lexiconOf(base), options as CodecOptions)) as unknown as Codec
)

// An encoder and a decoder that compose: the same marks, known at compile time, and every dimension written is read
type Pairable<D extends string, R extends string, ME extends Marks, MD extends Marks> =
  & Problem<
    "marks known only at runtime: build both from one codec",
    Marks extends ME ? "encoder" : Marks extends MD ? "decoder" : never
  >
  & Problem<
    "encoder and decoder marks differ",
    { [K in keyof Marks]: [ME[K]] extends [MD[K]] ? [MD[K]] extends [ME[K]] ? never : K : K }[keyof Marks]
  >
  & Problem<"dimensions written but not read", Exclude<D, R>>

// Writes as the encoder, reads as the decoder: their marks are the same, so the notation's other fields decide
// It writes only the symbols the decoder reads, so that what it writes reads back
const pairLexicons = (encoder: Lexicon, decoder: Lexicon): Lexicon => {
  const names = encoder.names.filter(([name, unit]) => {
    const read = decoder.tokens.get(name)
    return read !== undefined && (read === unit || UnitEquivalence(read, unit))
  })
  return new Lexicon(
    decoder.dimensions,
    decoder.tokens,
    names,
    { ...encoder.notation, read: decoder.notation.read },
    decoder
  )
}

/**
 * Derives an encoder: how quantities are written, with the options of a
 * codec but `read`.
 *
 * **Details**
 *
 * The base is a vocabulary or a codec; options given replace its own, the
 * others are kept. The result only writes: `encode` takes it,
 * `decode` does not.
 *
 * **Example** (Writing dollars as in the United States)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, Result } from "effect"
 *
 * const Money = Quantity.vocabulary({ USD: { "$": 0 } })
 * const us = Quantity.encoder(Money, { group: ",", space: "", position: "before" })
 *
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("-1234.5"), Money.units["$"])
 * Quantity.encode(price, us) // => Result.succeed("-$1,234.5")
 * ```
 *
 * @see {@link codec} for writing and reading
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const encoder: {
  <const O extends EncoderOptions<any>>(
    options: O & CodecCheck<UnitTable, O>
  ): <Units extends UnitTable, M extends Marks>(
    base: Codec<Units, M> & UnitsCheck<Units, O>
  ) => Encoder<EncodedDimensions<Units>, MarksOf<M, O>>
  <Units extends UnitTable, M extends Marks, const O extends EncoderOptions<Units>>(
    base: Codec<Units, M>,
    options: O & CodecCheck<Units, O>
  ): Encoder<EncodedDimensions<Units>, MarksOf<M, O>>
} = dual(
  (args) => isVocabulary(args[0]),
  (base: Encoder, options: EncoderOptions): Encoder => buildCodec(lexiconOf(base), options) as unknown as Encoder
)

/**
 * Derives a decoder: how quantities are read, from the marks and the
 * `read` options.
 *
 * **Details**
 *
 * The base is a vocabulary or a codec; options given replace its own, the
 * others are kept. The result only reads: `decode` takes it,
 * `encode` does not.
 *
 * **Example** (Reading what people type, strictly grouped)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const Money = Quantity.vocabulary({ USD: { "$": 0 } })
 * const typed = Quantity.decoder(Money, { group: ",", read: { ungrouped: false } })
 *
 * Result.isSuccess(Quantity.decode("$1,234.50", typed)) // => true
 * Result.isFailure(Quantity.decode("$1234.50", typed)) // => true
 * ```
 *
 * @see {@link codec} for writing and reading
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const decoder: {
  <const O extends DecoderOptions>(
    options: O & CodecCheck<UnitTable, O>
  ): <Units extends UnitTable, M extends Marks>(base: Codec<Units, M>) => Decoder<Units, MarksOf<M, O>>
  <Units extends UnitTable, M extends Marks, const O extends DecoderOptions>(
    base: Codec<Units, M>,
    options: O & CodecCheck<Units, O>
  ): Decoder<Units, MarksOf<M, O>>
} = dual(
  (args) => isVocabulary(args[0]),
  (base: Decoder, options: DecoderOptions): Decoder => buildCodec(lexiconOf(base), options) as unknown as Decoder
)

/**
 * Derives a codec from options known only at runtime, such as configuration,
 * failing with `QuantityError` when they are not consistent.
 *
 * **Example** (Options read from configuration)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const Money = Quantity.vocabulary({ USD: { "$": 0 } })
 * const scale: number = JSON.parse("2.5")
 *
 * Result.isFailure(Quantity.makeCodec(Money, { precision: { scale, mode: "half-even" } })) // => true
 * ```
 *
 * @see {@link codec} for options checked at compile time
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const makeCodec = <Units extends UnitTable, M extends Marks>(
  base: Codec<Units, M>,
  options: CodecOptions<Units>
): Result.Result<Codec<Units, Marks>, QuantityError> =>
  attempt(() => buildCodec(lexiconOf(base), options as CodecOptions) as unknown as Codec<Units, Marks>)

// ---------------------------------------------------------------------------
// Reading units and quantities
// ---------------------------------------------------------------------------

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const spaceClass = "[ \\t\\u00A0\\u202F\\u2009]"

// The amount's pattern for a notation: sign, integer digits, fraction, exponent, then the unit's text
const amountPattern = ({ decimal, group, grouping, read, space: unitSpace }: Notation): RegExp => {
  const signs = "\\-" + (read.plus ? "+" : "") + (read.unicodeMinus ? "−" : "") + (read.lookalikes ? "–" : "")
  const separator = group === ""
    ? undefined
    : read.lookalikes && (spaceSeparators as ReadonlyArray<string>).includes(group)
    ? "[ \\u00A0\\u202F\\u2009]"
    : read.lookalikes && (group === "'" || group === "’")
    ? "['’]"
    : escapeRegExp(group)
  const head = read.leadingZeros ? "\\d" : "[1-9]"
  // A grouped integer starts with 1 to 9 whatever the reading: `0,500` is no thousand but a decimal in another
  // notation, refused rather than read 1000 times too large
  const plainInteger = read.leadingZeros ? "\\d+" : "(?:0|[1-9]\\d*)"
  const integer = separator === undefined
    ? plainInteger
    : grouping === "indian"
    // Groups of two, then the last three digits
    ? `(?:[1-9]\\d?(?:${separator}\\d{2})*${separator}\\d{3}${
      read.ungrouped ? `|${plainInteger}` : `|${head}\\d{0,2}|0`
    })`
    : `(?:[1-9]\\d{0,2}(?:${separator}\\d{3})+${read.ungrouped ? `|${plainInteger}` : `|${head}\\d{0,2}|0`})`
  const number = `((?:${integer})${read.bareFraction ? "?" : ""})(?:${escapeRegExp(decimal)}(\\d${
    read.trailingPoint ? "*" : "+"
  }))?`
  // A form switched off never matches but keeps its groups, so the groups keep their numbers
  const off = (on: boolean) => on ? "" : "(?!)"
  const space = read.extraSpace ? "\\s*" : ""
  const exponent = `(?:${off(read.scientific)}[eE]([${signs}]?\\d+)|` +
    `${off(read.timesTen)}${space}[×·*]${space}10(?:\\^([${signs}]?\\d+)|([⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)))?`
  // What separates the amount from its unit
  const gap = read.extraSpace
    ? (unitSpace === "" || read.attachedUnit ? `${spaceClass}*` : `${spaceClass}+`)
    : read.attachedUnit && unitSpace !== ""
    ? `(?:${escapeRegExp(unitSpace)})?`
    : escapeRegExp(unitSpace)
  const edge = read.extraSpace ? `${spaceClass}*` : ""
  return new RegExp(`^${edge}([${signs}]?)${number}${exponent}(?:${gap}(\\S.*?))?${edge}$`, "su")
}

const readExponentText = (text: string, maximum: number): number => {
  const exponent = Number(text.replace("−", "-"))
  if (!(Math.abs(exponent) <= maximum)) {
    return invalid(`the exponent ${text} exceeds the maximum of ${maximum} in absolute value`)
  }
  return exponent
}

// Applies the reading option for decimals beyond the precision, in the unit written
const withinPrecision = (lexicon: Lexicon, self: QuantityImpl): Quantity => {
  const excess = lexicon.notation.read.excessDecimals
  if (excess === "keep") return self
  const precision = precisionFor(lexicon.notation, self.unit.dimension)
  // Zero is within every precision, tens and hundreds included
  if (
    precision === undefined || signDigits(self.digits) === 0 || strip(self.digits, self.exponent) >= -precision.scale
  ) return self
  if (excess === "reject") return invalid(`more than ${precision.scale} decimals`)
  const digits = divideShifted(self.digits, self.exponent + precision.scale, 1, precision.mode)
  return unchecked(self.unit, digits, -precision.scale)
}

const isDigitCode = (c: number): boolean => c >= 48 && c <= 57

const isSpaceCode = (c: number): boolean => c === 32 || c === 9 || c === 0xA0 || c === 0x202F || c === 0x2009

// The common shapes, scanned without the pattern: an optional "-", digits grouped exactly as the notation
// writes them or not at all, an optional fraction, then the end or the notation's space and a unit. Anything
// else returns undefined for the pattern to decide, so both always agree.
const readSimple = (lexicon: Lexicon, input: string): Quantity | undefined => {
  const notation = lexicon.notation
  const read = notation.read
  const length = input.length
  let i = 0
  let negative = false
  if (input.charCodeAt(0) === 45) {
    negative = true
    i = 1
  }
  const group = notation.group.length === 1 ? notation.group.charCodeAt(0) : -1
  if (notation.group.length > 1 || notation.grouping === "indian") return undefined
  let value = 0
  let count = 0
  // Digits since the last group separator, and whether a separator was seen
  let run = 0
  let grouped = false
  const start = i
  for (; i < length; i++) {
    const c = input.charCodeAt(i)
    if (isDigitCode(c)) {
      value = value * 10 + (c - 48)
      count++
      run++
    } else if (c === group) {
      if (grouped ? run !== 3 : run < 1 || run > 3 || input.charCodeAt(start) === 48) return undefined
      grouped = true
      run = 0
    } else break
  }
  if (count === 0 || (grouped && run !== 3)) return undefined
  if (group !== -1 && !grouped && count > 3 && !read.ungrouped) return undefined
  if (!read.leadingZeros && input.charCodeAt(start) === 48 && i - start > 1) return undefined
  let fraction = 0
  if (i < length && input.charCodeAt(i) === notation.decimal.charCodeAt(0)) {
    const from = ++i
    for (; i < length && isDigitCode(input.charCodeAt(i)); i++) {
      value = value * 10 + (input.charCodeAt(i) - 48)
      count++
    }
    fraction = i - from
    if (fraction === 0) return undefined
  }
  if (count > 15) return undefined
  const signed = negative && value !== 0 ? -value : value
  if (i === length) {
    return read.unitless ? withinPrecision(lexicon, unchecked(one, signed, -fraction || 0) as QuantityImpl) : undefined
  }
  // Exactly the notation's space, then a unit that starts and ends without spaces and is not an exponent
  const space = notation.space
  if (space.length !== 1 || input.charCodeAt(i) !== space.charCodeAt(0)) return undefined
  const first = input.charCodeAt(i + 1)
  if (i + 1 >= length || isSpaceCode(first) || first === 0xD7 || first === 0xB7 || first === 42) return undefined
  if (isSpaceCode(input.charCodeAt(length - 1))) return undefined
  // A unit has no space: what follows is more than a unit, not to be hashed for the cache
  if (input.indexOf(" ", i + 2) !== -1) return undefined
  const rest = input.slice(i + 1)
  const cached = unitsCache(lexicon).get(rest)
  if (cached === undefined || Result.isFailure(cached)) return undefined
  return withinPrecision(lexicon, unchecked(cached.success, signed, -fraction || 0) as QuantityImpl)
}

const isSignCode = (c: number): boolean => c === 45 || c === 43 || c === 0x2212 || c === 0x2013
const isSuperscriptCode = (c: number): boolean => c === 0xB9 || c === 0xB2 || c === 0xB3 || (c >= 0x2070 && c <= 0x2079)
// Where an amount starts: a digit, or a decimal separator before one
const startsAmount = (text: string, i: number): boolean => {
  const c = text.charCodeAt(i)
  return isDigitCode(c) || ((c === 46 || c === 44) && isDigitCode(text.charCodeAt(i + 1)))
}

// Accounting parentheses and a unit written before the amount, rearranged into the usual form: sign,
// amount, the notation's space, unit. A text in neither form, or not quite in one, is returned as it is,
// to fail as it would have.
const rearranged = (notation: Notation, input: string): string => {
  const read = notation.read
  let text = input
  if (read.extraSpace) {
    // The spaces the pattern allows around the text, not all of Unicode's
    let a = 0
    let b = text.length
    while (a < b && (isSpaceCode(text.charCodeAt(a)) || text.charCodeAt(a) === 9)) a++
    while (b > a && (isSpaceCode(text.charCodeAt(b - 1)) || text.charCodeAt(b - 1) === 9)) b--
    text = text.slice(a, b)
  }
  let negative = false
  if (read.parentheses || notation.negative === "parentheses") {
    const open = text.indexOf("(")
    const close = text.indexOf(")")
    if (open !== -1) {
      if (close < open || text.indexOf("(", open + 1) !== -1 || text.indexOf(")", close + 1) !== -1) return input
      const inner = text.slice(open + 1, close)
      const last = inner.charCodeAt(inner.length - 1)
      // Around the whole text, or around the amount alone
      const whole = open === 0 && close === text.length - 1
      if (!whole && !(startsAmount(inner, 0) && (isDigitCode(last) || isSuperscriptCode(last)))) return input
      text = text.slice(0, open) + inner + text.slice(close + 1)
      negative = true
    }
  }
  if (read.unitBefore || notation.position === "before") {
    const signed = isSignCode(text.charCodeAt(0)) ? 1 : 0
    const first = text.charCodeAt(signed)
    if (signed < text.length && !startsAmount(text, signed) && !isSpaceCode(first) && first !== 9) {
      // The unit runs to a space, a digit (but an exponent's: m^2, m^-1) or a sign before one
      let end = signed
      let exponent = false
      for (; end < text.length; end++) {
        const c = text.charCodeAt(end)
        if (isSpaceCode(c) || c === 9) break
        // Parentheses are not part of a unit: left for the pattern to refuse
        if (c === 40 || c === 41) return input
        if (c === 94) exponent = true
        else if (exponent && (isDigitCode(c) || (c === 45 && isDigitCode(text.charCodeAt(end + 1))))) continue
        else {
          exponent = false
          if (startsAmount(text, end)) break
          if (isSignCode(c) && startsAmount(text, end + 1)) break
        }
      }
      let at = end
      while (at < text.length && (isSpaceCode(text.charCodeAt(at)) || text.charCodeAt(at) === 9)) at++
      const gap = text.slice(end, at)
      const rest = text.slice(at)
      if (!(gap === notation.space || read.extraSpace || (gap === "" && read.attachedUnit))) return input
      // Attached, a unit ending in a letter reads as a power, unless the codec writes it so: `cm3` is no 3 cm but a
      // cube, `m2` no 2 m but a square; `€12` is twelve euros
      if (gap === "" && notation.space !== "" && /[\p{L}\p{M}]$/u.test(text.slice(signed, end))) return input
      // A unit on each side of the amount (`m 5 km`) is no unit before it: left for the pattern to refuse
      if (/[^\p{Nd}\p{No}eE\s.,'’+\-−–/^×⁻()]/u.test(rest)) return input
      text = text.slice(0, signed) + rest + notation.space + text.slice(signed, end)
    }
  }
  if (!negative) return text
  // A sign inside the parentheses too: refused
  return isSignCode(text.charCodeAt(0)) ? input : "-" + text
}

const readAmount = (lexicon: Lexicon, input: string): Quantity => {
  const read = lexicon.notation.read
  if (input.length > read.maximumLength) {
    return invalid(`the text is longer than the maximum of ${read.maximumLength} characters`)
  }
  const simple = readSimple(lexicon, input)
  if (simple !== undefined) return simple
  if (read.compound) {
    const parts = compoundParts(input)
    if (parts !== undefined) {
      // Not every space before a digit separates parts: `€ 12.50`, `1.5 × 10^3 €` read as one amount
      try {
        return readCompound(lexicon, parts, input)
      } catch (compound) {
        try {
          return readSingle(lexicon, input)
        } catch {
          throw compound
        }
      }
    }
  }
  return readSingle(lexicon, input)
}

// A compound amount: parts split where a unit is followed by spaces then a digit, `1 km 200 m`
const compoundParts = (input: string): Array<string> | undefined => {
  let parts: Array<string> | undefined
  let start = 0
  const length = input.length
  for (let i = 1; i < length; i++) {
    if (!isSpaceCode(input.charCodeAt(i))) continue
    const before = input.charCodeAt(i - 1)
    if (
      isDigitCode(before) || isSpaceCode(before) || before === 46 || before === 44 || before === 39 || before === 0x2019
    ) {
      continue
    }
    let j = i + 1
    while (j < length && isSpaceCode(input.charCodeAt(j))) j++
    if (j < length && isDigitCode(input.charCodeAt(j))) {
      ;(parts ??= []).push(input.slice(start, i))
      start = j
      i = j
    }
  }
  if (parts === undefined) return undefined
  parts.push(input.slice(start))
  return parts
}

// Parts of one dimension, units decreasing, summed exactly in the last unit; the first part's sign is the whole's
const readCompound = (lexicon: Lexicon, parts: ReadonlyArray<string>, shown: string): Quantity => {
  const values = parts.map((part) => (readSimple(lexicon, part) ?? readMatched(lexicon, part, part)) as QuantityImpl)
  const first = values[0]
  // From the text, so that `-0 km 200 m` is negative
  const head = parts[0].charCodeAt(0)
  const negative = head === 45 || head === 0x2212 || head === 0x2013
  let total = values[values.length - 1]
  for (let i = values.length - 1; i > 0; i--) {
    const smaller = values[i]
    const larger = values[i - 1]
    if (Dimension.isDimensionless(larger.unit.dimension) || Dimension.isDimensionless(smaller.unit.dimension)) {
      return invalid(`each part of ${JSON.stringify(shown)} needs a unit`)
    }
    if (!Dimension.Equivalence(larger.unit.dimension, smaller.unit.dimension)) {
      return invalid(`the parts of ${JSON.stringify(shown)} are of different dimensions`)
    }
    // By their factors, not their scales: a foot and an inch share a scale
    if (
      !(compareValues(unchecked(larger.unit, 1, 0) as QuantityImpl, unchecked(smaller.unit, 1, 0) as QuantityImpl) > 0)
    ) {
      return invalid(`the units of ${JSON.stringify(shown)} must decrease`)
    }
    // A later part is less than one of the unit before: `1 h 70 min` is no compound amount
    const magnitude = unchecked(smaller.unit, absDigits(smaller.digits), smaller.exponent) as QuantityImpl
    if (!(compareValues(magnitude, unchecked(larger.unit, 1, 0) as QuantityImpl) < 0)) {
      return invalid(`a part of ${JSON.stringify(shown)} is not less than one of the unit before it`)
    }
  }
  // The parts after the first carry no sign: they add to its magnitude
  for (let i = values.length - 2; i > 0; i--) total = add(total, values[i], false) as QuantityImpl
  return add(negative ? negateImpl(total) : total, first, false)
}

const negateImpl = (self: QuantityImpl): QuantityImpl =>
  unchecked(self.unit, negateDigits(self.digits), self.exponent) as QuantityImpl

// One amount: rearranged when the codec reads a unit before it or parentheses, then matched
const readSingle = (lexicon: Lexicon, input: string): Quantity => {
  const notation = lexicon.notation
  const read = notation.read
  // Only codecs that read these forms pay for looking for them; a fraction is read after the unit too (`h 1/3`)
  const text =
    read.unitBefore || read.parentheses || notation.position === "before" || notation.negative === "parentheses"
      ? rearranged(notation, input)
      : input
  if (read.fractions || notation.fractions) {
    const fraction = readFraction(lexicon, input) ?? (text === input ? undefined : readFraction(lexicon, text))
    if (fraction !== undefined) return fraction
  }
  return readMatched(lexicon, text, input)
}

// `n/d unit`: `n` of the unit divided by `d`, exactly; undefined when the text is not a fraction
const vulgarFractions: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["½", [1, 2]],
  ["⅓", [1, 3]],
  ["⅔", [2, 3]],
  ["¼", [1, 4]],
  ["¾", [3, 4]],
  ["⅕", [1, 5]],
  ["⅖", [2, 5]],
  ["⅗", [3, 5]],
  ["⅘", [4, 5]],
  ["⅙", [1, 6]],
  ["⅚", [5, 6]],
  ["⅐", [1, 7]],
  ["⅛", [1, 8]],
  ["⅜", [3, 8]],
  ["⅝", [5, 8]],
  ["⅞", [7, 8]],
  ["⅑", [1, 9]],
  ["⅒", [1, 10]]
])

const readFraction = (lexicon: Lexicon, input: string): Quantity | undefined => {
  // A sign, an optional whole part, then `n/d` or a fraction character: `1/3 h`, `1 1/2 h`, `1½ h`, `½ h`
  const match =
    /^(\s*[-−–+]?)(?:(\d+)(?:[ \u00A0\u202F](?=\d+\/|[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅐⅛⅜⅝⅞⅑⅒])|(?=[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅐⅛⅜⅝⅞⅑⅒])))?(?:(\d+)\/(\d+)|([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅐⅛⅜⅝⅞⅑⅒]))(?![\d/])(.*)$/s
      .exec(input)
  if (match === null) return undefined
  const [, sign, whole, n, denominatorText, character, rest] = match
  const vulgar = character === undefined ? undefined : vulgarFractions.get(character)!
  const d = BigInt(vulgar === undefined ? denominatorText : vulgar[1])
  if (d === BigInt(0)) return invalid(`a zero denominator in ${JSON.stringify(input)}`)
  // After a whole part, a proper fraction only: `10 000/3` grouped by spaces is no `10 0/3`
  if (whole !== undefined && vulgar === undefined && (n.charCodeAt(0) === 48 || BigInt(n) >= d)) {
    return invalid(`a whole part before an improper fraction in ${JSON.stringify(input)}`)
  }
  const numerator = BigInt(whole ?? 0) * d + BigInt(vulgar === undefined ? n : vulgar[0])
  // Read as the codec writes an integer, grouped: a strict codec takes it (`1234567/60 min`)
  const q = readSingle(lexicon, sign + groupDigits(`${numerator}`, lexicon.notation) + rest) as QuantityImpl
  // The amount is the numerator alone: decimals, groups, an exponent or another fraction after the denominator
  // (`1/3.5`, `1/3 000`, `1/3e2`, `3 4/5 6/7`, `1/3¾`) are refused, never joined to it
  const read = BigInt(q.digits)
  const signed = /[-−–]/.test(sign) ? -numerator : numerator
  if (
    q.exponent >= 0
      ? read * BigInt(10) ** BigInt(q.exponent) !== signed
      : read !== signed * BigInt(10) ** BigInt(-q.exponent)
  ) {
    return invalid(`more digits after a fraction in ${JSON.stringify(input)}`)
  }
  const unit = q.unit as UnitImpl
  return unchecked(factoredUnit(unit.dimension, unit.scale, unit.numerator, unit.denominator * d), q.digits, q.exponent)
}

// Reads `input` with the codec's pattern; `shown` is the text as given, for messages
const readMatched = (lexicon: Lexicon, input: string, shown: string): Quantity => {
  const read = lexicon.notation.read
  const match = (lexicon.pattern ??= amountPattern(lexicon.notation)).exec(input)
  if (match === null) return invalid(`invalid amount ${JSON.stringify(shown)}`)
  const [, sign, integer = "", fraction = "", e, power, superscript, rest] = match
  const digits = (lexicon.notation.group === "" ? integer : integer.replace(/\D/g, "")) + fraction
  if (digits === "") return invalid(`invalid amount ${JSON.stringify(shown)}`)
  const exponent = e !== undefined
    ? readExponentText(e, read.maximumExponent)
    : power !== undefined
    ? readExponentText(power, read.maximumExponent)
    : superscript !== undefined
    ? readExponentText(
      Array.from(superscript, (c) => c === "⁻" ? "-" : internal.superscripts.get(c)).join(""),
      read.maximumExponent
    )
    : 0
  // Digits straight from the text: a number while it is exact, no BigDecimal on the way
  const magnitude = digits.length <= 15 ? Number(digits) : demote(BigInt(digits))
  const value = (sign === "-" || sign === "−" || sign === "–") && magnitude !== 0 ? negateDigits(magnitude) : magnitude
  const at = exponent - fraction.length || 0
  if (rest === undefined) {
    return read.unitless
      ? withinPrecision(lexicon, unchecked(one, value, at) as QuantityImpl)
      : invalid(`expected a unit after the amount in ${JSON.stringify(shown)}`)
  }
  // With spaces as group marks, a digit after the space may be more of the amount: `5 1/m` is refused
  if (
    isDigitCode(rest.charCodeAt(0)) && lexicon.notation.group !== "" &&
    isSpaceCode(lexicon.notation.group.charCodeAt(0))
  ) {
    return invalid(`a unit starting with a digit after an amount grouped by spaces in ${JSON.stringify(shown)}`)
  }
  // Units repeat far more than amounts: the unit's text is looked up in the unit cache first
  const cached = unitsCache(lexicon).get(rest)
  if (cached !== undefined && Result.isSuccess(cached)) {
    return withinPrecision(lexicon, unchecked(cached.success, value, at) as QuantityImpl)
  }
  const unit = attempt(() => readUnit(lexicon, rest))
  if (Result.isSuccess(unit)) {
    const units = unitsCache(lexicon)
    if (units.size < parsedLimit && rest.length <= cachedLength) units.set(rest, unit)
    return withinPrecision(lexicon, unchecked(unit.success, value, at) as QuantityImpl)
  }
  // What looks like more of the amount is reported as such, not as an unknown unit
  if (/^[\d.,'’]/.test(rest)) {
    const hint = /^\d/.test(rest) && lexicon.notation.group === "" ? ": digit groups need a codec with grouping" : ""
    return invalid(`invalid amount ${JSON.stringify(shown)}${hint}`)
  }
  throw unit.failure
}

const readToken = (lexicon: Lexicon, token: string): Unit =>
  lexicon.tokens.get(token) ??
    (lexicon.notation.read.anyCase ? foldedTokens(lexicon).get(caseKey(token)) : undefined) ??
    invalid(`unknown unit ${JSON.stringify(token)}`)

const foldedTokens = (lexicon: Lexicon): Map<string, Unit> => {
  if (lexicon.folded !== undefined) return lexicon.folded
  const folded = new Map<string, Unit>()
  for (const [token, unit] of lexicon.tokens) {
    const key = caseKey(token)
    if (!folded.has(key)) folded.set(key, unit)
  }
  return lexicon.folded = folded
}

const readExponent = (input: string): number =>
  internal.readExponent(input) ?? invalid(`invalid exponent ${JSON.stringify(input)}`)

// Trailing superscript digits are an exponent: `m²`, `m⁻¹`, `m¹⁰`
// A unit's exponent is at most 1000, whatever the profile: no physical unit has a larger one, and its power is
// computed before its size can be bounded; a unit with a larger exponent is neither read nor written
const maximumUnitExponent = 1000

const boundedExponent = (n: number): number =>
  Math.abs(n) > maximumUnitExponent ? invalid(`an exponent past ${maximumUnitExponent} in a unit`) : n

const readFactor = (lexicon: Lexicon, factor: string): Unit => {
  const parts = factor.split("^")
  if (parts.length === 2) {
    return raiseUnit(readToken(lexicon, parts[0]), boundedExponent(readExponent(parts[1])))
  }
  if (parts.length > 2) return invalid(`invalid factor ${JSON.stringify(factor)}`)
  let start = factor.length
  let exponent = ""
  while (start > 0) {
    const digit = internal.superscripts.get(factor[start - 1])
    if (digit === undefined) break
    exponent = digit + exponent
    start--
  }
  if (start === factor.length) return readToken(lexicon, factor)
  return raiseUnit(readToken(lexicon, factor.slice(0, start)), boundedExponent(readExponent(exponent)))
}

const readProduct = (lexicon: Lexicon, input: string): Unit =>
  input.split("·").reduce((acc: Unit, factor) => multiplyUnit(acc, readFactor(lexicon, factor)), one)

// A unit read from text, its power of ten bounded as the amount's exponent is
const readUnit = (lexicon: Lexicon, input: string): Unit => {
  const unit = readUnitUnbounded(lexicon, input)
  // The vocabulary's own units always read, whatever the bound
  const maximum = Math.max(lexicon.notation.read.maximumExponent, lexicon.largestScale)
  if (!(Math.abs(unit.scale) <= maximum)) {
    return invalid(`the unit's power of ten exceeds the maximum of ${maximum} in absolute value`)
  }
  return unit
}

const readUnitUnbounded = (lexicon: Lexicon, input: string): Unit => {
  // Spaces between units are products, when the codec reads them so
  const text = lexicon.notation.read.spaceProduct && /\S\s+\S/.test(input)
    ? input.trim().replace(/\s+/g, "·")
    : input
  const parts = text.replaceAll("*", "·").split("/")
  switch (parts.length) {
    case 1:
      return readProduct(lexicon, parts[0])
    case 2: {
      const [numerator, denominator] = parts
      if (numerator.includes("(") || numerator.includes(")")) return invalid("parentheses only around a denominator")
      const n = numerator === "1" ? one : readProduct(lexicon, numerator)
      // Several factors below the solidus in parentheses, as the SI writes them (`J/(kg·K)`); none nested
      if (denominator.startsWith("(") && denominator.endsWith(")")) {
        const inner = denominator.slice(1, -1)
        if (inner === "" || inner.includes("(") || inner.includes(")")) {
          return invalid("one pair of parentheses, not empty")
        }
        return divideUnit(n, readProduct(lexicon, inner))
      }
      if (denominator.includes("(") || denominator.includes(")")) {
        return invalid("parentheses around the whole denominator")
      }
      if (denominator.includes("·")) {
        return invalid("a denominator of several factors is in parentheses: `a/(b·c)`, not `a/b·c`")
      }
      return divideUnit(n, readFactor(lexicon, denominator))
    }
    default:
      return invalid("at most one `/` is allowed")
  }
}

// A cached result first, with no allocation
const withLexicon = <A>(
  label: string,
  input: string,
  vocabulary: Encoder | Decoder,
  cache: (lexicon: Lexicon) => Map<string, Result.Result<A, QuantityError>>,
  read: (lexicon: Lexicon, input: string) => A
): Result.Result<A, QuantityError> => {
  const lexicon = lexiconOf(vocabulary)
  const cached = cache(lexicon).get(input)
  return cached !== undefined ? cached : readAndCache(label, input, lexicon, cache, read)
}

// Kept apart from the cached path: its closure would make every call allocate a context
const readAndCache = <A>(
  label: string,
  input: string,
  lexicon: Lexicon,
  cache: (lexicon: Lexicon) => Map<string, Result.Result<A, QuantityError>>,
  read: (lexicon: Lexicon, input: string) => A
): Result.Result<A, QuantityError> => {
  const parsed = cache(lexicon)
  let result: Result.Result<A, QuantityError>
  // A direct try: no closures on the way
  try {
    result = Result.succeed(read(lexicon, input))
  } catch (error) {
    const message = isQuantityError(error) || Dimension.isDimensionError(error) ? error.message : undefined
    if (message === undefined) throw error
    result = Result.fail(new QuantityError({ message: `Invalid ${label} ${JSON.stringify(input)}: ${message}`, input }))
  }
  // Short inputs only: a cache must not keep large attacker-chosen strings alive
  if (parsed.size < parsedLimit && input.length <= cachedLength) parsed.set(input, result)
  return result
}

/**
 * Reads a unit from text through a declared vocabulary, failing with
 * `QuantityError` for unknown tokens, invalid syntax, or an invalid
 * vocabulary.
 *
 * **Details**
 *
 * The text is factors joined by `·` or `*`, optionally followed by one `/` and
 * a single factor (`a/b·c` and `a/b/c` are ambiguous and refused). A factor is
 * a token, `token^n`, or a token with superscript digits (`m²`, `m⁻¹`). A
 * token is one of the vocabulary's symbols, or else one of its declared
 * dimension names at scale `0`. `1` is accepted only as a whole numerator
 * (`1/s`). No whitespace is allowed.
 *
 * Symbol and dimension names must satisfy `Dimension.isValidName`. The
 * result's dimension is known only at runtime.
 *
 * **Example** (Reading finance jargon)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const vocabulary = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, seat: {}, "1": { "%": -2 } })
 *
 * Quantity.formatUnit(Quantity.parseUnitUnsafe("k€/seat", vocabulary)) // => "EUR·seat^-1×10^3"
 * Quantity.formatUnit(Quantity.parseUnitUnsafe("€·%", vocabulary)) // => "EUR×10^-2"
 * Result.isFailure(Quantity.parseUnit("k$", vocabulary)) // => true
 * ```
 *
 * @see {@link parseUnitUnsafe} for throwing validation
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const parseUnit: {
  (decoder: Decoder): (input: string) => Result.Result<Unit, QuantityError>
  (input: string, decoder: Decoder): Result.Result<Unit, QuantityError>
} = dual(
  2,
  (input: string, vocabulary: Decoder): Result.Result<Unit, QuantityError> =>
    withLexicon("Unit", input, vocabulary, unitsCache, readUnit)
)

/**
 * Reads a unit from text through a declared vocabulary and throws
 * `QuantityError` for invalid input.
 *
 * @see {@link parseUnit} for non-throwing validation
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const parseUnitUnsafe: {
  (decoder: Decoder): (input: string) => Unit
  (input: string, decoder: Decoder): Unit
} = dual(2, (input: string, vocabulary: Decoder): Unit => Result.getOrThrow(parseUnit(input, vocabulary)))

const readQuantity = (lexicon: Lexicon, input: string): Quantity => readAmount(lexicon, input)

/**
 * Reads a quantity from text through a declared vocabulary, failing with
 * `QuantityError` for an invalid amount, unit, or vocabulary.
 *
 * **Details**
 *
 * The text is a decimal amount, optionally followed by one space and a unit
 * in the syntax of `parseUnit`; an amount alone is dimensionless. The
 * result's dimension is known only at runtime.
 *
 * @see {@link encode} for the inverse operation
 * @see {@link refine} for typing the result
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const decode: {
  <Units extends UnitTable>(
    decoder: Decoder<Units>
  ): (input: string) => Result.Result<Quantity<Decoded<Units>>, QuantityError>
  <Units extends UnitTable>(
    input: string,
    decoder: Decoder<Units>
  ): Result.Result<Quantity<Decoded<Units>>, QuantityError>
} = dual(
  2,
  (input: string, decoder: Decoder): Result.Result<Quantity, QuantityError> => {
    const lexicon = lexiconOf(decoder)
    const length = input.length
    // Texts just read come back: a slot chosen without hashing, then one comparison
    const slot = length === 0 ? 0 : (length * 31 + input.charCodeAt(0) + input.charCodeAt(length - 1) * 7) & 15
    const recent = lexicon.recent ??= new Array(32)
    if (recent[slot << 1] === input) return recent[(slot << 1) + 1]
    // A usual text is read faster than a fresh one is hashed for the cache: the cache keeps the other forms
    const simple = length <= lexicon.notation.read.maximumLength ? readSimpleOrNot(lexicon, input) : undefined
    const result = simple !== undefined
      ? Result.succeed(simple)
      : withLexicon("Quantity", input, decoder, quantitiesCache, readQuantity)
    if (length <= cachedLength) {
      recent[slot << 1] = input
      recent[(slot << 1) + 1] = result
    }
    return result
  }
)

// The fast paths, or undefined: whatever they would refuse, the full reader reads and reports
const readSimpleOrNot = (lexicon: Lexicon, input: string): Quantity | undefined => {
  try {
    const simple = readSimple(lexicon, input)
    if (simple !== undefined || !lexicon.notation.read.compound) return simple
    const parts = compoundParts(input)
    return parts === undefined ? undefined : readCompound(lexicon, parts, input)
  } catch {
    return undefined
  }
}

/**
 * Reads a quantity from text through a declared vocabulary and throws
 * `QuantityError` for invalid input.
 *
 * @see {@link decode} for non-throwing validation
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const decodeUnsafe: {
  <Units extends UnitTable>(decoder: Decoder<Units>): (input: string) => Quantity<Decoded<Units>>
  <Units extends UnitTable>(input: string, decoder: Decoder<Units>): Quantity<Decoded<Units>>
} = dual(2, (input: string, decoder: Decoder): Quantity => Result.getOrThrow(decode(input, decoder)))

// ---------------------------------------------------------------------------
// Digit arithmetic, on numbers while exact, then bigints
// ---------------------------------------------------------------------------

// A quantity is `digits × 10^exponent` in its unit. The digits are a JS number
// while they are a safe integer, else a bigint, so the usual arithmetic is on
// small integers that V8 keeps unboxed: no allocation besides the result.
type Digits = number | bigint

const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)

const minSafe = -maxSafe

const powersOfTen: ReadonlyArray<number> = Array.from({ length: 16 }, (_, i) => 10 ** i)

const demote = (d: bigint): Digits => d <= maxSafe && d >= minSafe ? Number(d) : d

const toBigInt = (d: Digits): bigint => typeof d === "bigint" ? d : BigInt(d)

// `d × 10^k` for `k >= 0`
// The most zeros an exact sum aligns its amounts with: past it, the exact result would have millions of digits
const maximumShift = 1_000_000

const shift = (d: Digits, k: number): Digits => {
  if (k === 0) return d
  // Zero aligned is zero, at any distance: no power of ten is built for it
  if (signDigits(d) === 0) return 0
  if (k > maximumShift) {
    throw new QuantityError({ message: `an exact result past ${maximumShift} digits, from amounts that far apart` })
  }
  if (typeof d === "number" && k < 16) {
    const r = d * powersOfTen[k]
    if (Number.isSafeInteger(r)) return r
  }
  return demote(toBigInt(d) * BigInt(10) ** BigInt(k))
}

const addDigits = (x: Digits, y: Digits): Digits => {
  if (typeof x === "number" && typeof y === "number") {
    const r = x + y
    if (Number.isSafeInteger(r)) return r
  }
  return demote(toBigInt(x) + toBigInt(y))
}

const multiplyDigits = (x: Digits, y: Digits): Digits => {
  if (typeof x === "number" && typeof y === "number") {
    const r = x * y
    // `r === 0` also turns -0 into 0
    if (Number.isSafeInteger(r)) return r === 0 ? 0 : r
  }
  return demote(toBigInt(x) * toBigInt(y))
}

const negateDigits = (d: Digits): Digits => typeof d === "number" ? (d === 0 ? 0 : -d) : demote(-d)

// Number and bigint compare exactly with the relational operators
const compareDigits = (x: Digits, y: Digits): -1 | 0 | 1 => x < y ? -1 : x > y ? 1 : 0

const signDigits = (d: Digits): -1 | 0 | 1 => d > 0 ? 1 : d < 0 ? -1 : 0

const absDigits = (d: Digits): Digits => d < 0 ? negateDigits(d) : d

const isOdd = (d: Digits): boolean => typeof d === "number" ? d % 2 !== 0 : d % BigInt(2) !== BigInt(0)

// Whether a truncated quotient moves one step away from zero under `mode`, given the
// direction of the exact quotient and how its remainder compares with one half
const isRoundingMode = (mode: unknown): mode is BigDecimal.RoundingMode => roundingModes.includes(mode as any)

// Refuses an unknown mode, even where the result happens to be exact
const checkMode = (mode: BigDecimal.RoundingMode): void => {
  if (!isRoundingMode(mode)) invalid(`invalid rounding mode ${JSON.stringify(mode)}`)
}

const roundsAway = (mode: BigDecimal.RoundingMode, direction: -1 | 1, half: -1 | 0 | 1, q: Digits): boolean => {
  switch (mode) {
    case "to-zero":
      return false
    case "from-zero":
      return true
    case "ceil":
      return direction > 0
    case "floor":
      return direction < 0
  }
  if (half !== 0) return half > 0
  switch (mode) {
    case "half-ceil":
      return direction > 0
    case "half-floor":
      return direction < 0
    case "half-to-zero":
      return false
    case "half-from-zero":
      return true
    case "half-even":
      return isOdd(q)
    case "half-odd":
      return !isOdd(q)
  }
}

// The integer quotient `x / y` rounded by `mode`; `y` is not zero
const divideDigits = (x: Digits, y: Digits, mode: BigDecimal.RoundingMode): Digits => {
  let q: Digits
  let r: Digits
  let half: -1 | 0 | 1
  if (typeof x === "number" && typeof y === "number") {
    // `%` is exact on doubles, so the division of `x - r` by `y` is exact too
    r = x % y
    if (r === 0) return x / y + 0
    q = (x - r) / y + 0
    const twice = Math.abs(r) * 2
    const size = Math.abs(y)
    half = twice > size ? 1 : twice < size ? -1 : 0
  } else {
    const xb = toBigInt(x)
    const yb = toBigInt(y)
    const rb = xb % yb
    if (rb === BigInt(0)) return demote(xb / yb)
    q = demote(xb / yb)
    r = rb
    const twice = (rb < BigInt(0) ? -rb : rb) * BigInt(2)
    const size = yb < BigInt(0) ? -yb : yb
    half = twice > size ? 1 : twice < size ? -1 : 0
  }
  const direction = signDigits(r) === signDigits(y) ? 1 : -1
  return roundsAway(mode, direction, half, q) ? addDigits(q, direction) : q
}

// Divides `x × 10^k` by `y`, rounded by `mode`; `y` is not zero
const divideShifted = (x: Digits, k: number, y: Digits, mode: BigDecimal.RoundingMode): Digits =>
  // Zero divided is zero, at any distance: no power of ten is built for the divisor
  signDigits(x) === 0 ? 0 : k >= 0 ? divideDigits(shift(x, k), y, mode) : divideDigits(x, shift(y, -k), mode)

const gcdDigits = (x: Digits, y: Digits): Digits => {
  x = absDigits(x)
  y = absDigits(y)
  if (typeof x === "number" && typeof y === "number") {
    while (y !== 0) [x, y] = [y, x % y]
    return x
  }
  let a = toBigInt(x)
  let b = toBigInt(y)
  while (b !== BigInt(0)) [a, b] = [b, a % b]
  return demote(a)
}

let quotientDigits: Digits = 0

// The quotient `x / y × 10^exponent` in `unit` when it has no finite decimal: the reduced numerator as the amount, the
// denominator in the unit's factor. Exact, and a value for every pair of amounts: equal values, equal quotients
const quotientIn = (unit: Unit, x: Digits, y: Digits, exponent: number): Outcome<Quantity, "out-of-range"> => {
  let n = toBigInt(x)
  let d = toBigInt(y)
  if (d < bigZero) {
    n = -n
    d = -d
  }
  const g = gcd(n, d)
  n /= g
  d /= g
  const u = unit as UnitImpl
  let factored: Unit
  try {
    factored = factoredUnit(u.dimension, u.scale, u.numerator, u.denominator * d)
  } catch (error) {
    // A factor past the bound
    if (isQuantityError(error)) return "out-of-range"
    throw error
  }
  return unchecked(factored, demote(n), exponent)
}

// The exact decimal quotient `x / y`, as `quotientDigits × 10^-k` with `k` returned,
// or `undefined` when it does not terminate (or `y` is zero)
const divideExactly = (x: Digits, y: Digits): number | undefined => {
  if (signDigits(y) === 0) return undefined
  const g = gcdDigits(x, y)
  let d = divideDigits(y, g, "to-zero")
  // A reduced fraction terminates when its denominator is 2^a × 5^b
  let twos = 0
  let fives = 0
  while (isMultiple(d, 2)) {
    d = divideDigits(d, 2, "to-zero")
    twos++
  }
  while (isMultiple(d, 5)) {
    d = divideDigits(d, 5, "to-zero")
    fives++
  }
  if (compareDigits(absDigits(d), 1) !== 0) return undefined
  const k = Math.max(twos, fives)
  quotientDigits = divideDigits(shift(divideDigits(x, g, "to-zero"), k), divideDigits(y, g, "to-zero"), "to-zero")
  return k
}

const isMultiple = (d: Digits, m: number): boolean => typeof d === "number" ? d % m === 0 : d % BigInt(m) === BigInt(0)

// Scratch registers, so that helpers return two values without allocating
let alignedX: Digits = 0

let alignedY: Digits = 0

// Aligns `x × 10^xe` and `y × 10^ye` at their common exponent, which it returns
const alignAt = (xd: Digits, xe: number, yd: Digits, ye: number): number => {
  // Zero is zero at any exponent: aligned with the other amount as it is, however far apart they are written
  if (signDigits(yd) === 0) {
    alignedX = xd
    alignedY = 0
    return xe
  }
  if (signDigits(xd) === 0) {
    alignedX = 0
    alignedY = yd
    return ye
  }
  const e = Math.min(xe, ye)
  alignedX = shift(xd, xe - e)
  alignedY = shift(yd, ye - e)
  return e
}

let strippedDigits: Digits = 0

// Removes the trailing zeros of `d × 10^e`, leaving the digits in `strippedDigits`
const strip = (d: Digits, e: number): number => {
  if (typeof d === "bigint") {
    // The zeros counted in its decimal text, read once: dividing by ten zero by zero costs the square of the digits
    if (d % BigInt(10) === BigInt(0) && d !== BigInt(0)) {
      const text = d.toString()
      let end = text.length
      while (text.charCodeAt(end - 1) === 48) end--
      e += text.length - end
      d = BigInt(text.slice(0, end))
    }
    d = demote(d)
  }
  if (typeof d === "number") {
    while (d !== 0 && d % 10 === 0) {
      d = d / 10
      e++
    }
  }
  strippedDigits = d
  return d === 0 ? 0 : e
}

let scalarDigits: Digits = 0

// Reads a scalar as digits (left in `scalarDigits`) and the exponent it returns
// The scalar's digits go to `scalarDigits`, its exponent is returned; undefined for a number not finite
const readScalar = (n: Scalar): number | undefined => {
  if (typeof n === "number") {
    if (Number.isSafeInteger(n)) {
      scalarDigits = n + 0
      return 0
    }
    if (!Number.isFinite(n)) return undefined
    // The shortest decimal that reads back as `n`, by arithmetic: the fewest decimals whose digits, divided
    // back, give `n` exactly; text only beyond fifteen decimals or safe digits
    for (let k = 1; k < 16; k++) {
      const p = powersOfTen[k]
      const m = Math.round(n * p)
      if (!Number.isSafeInteger(m)) break
      if (m / p === n) {
        scalarDigits = m + 0
        return -k
      }
    }
    n = BigDecimal.fromNumberUnsafe(n)
  }
  if (typeof n === "bigint") {
    scalarDigits = demote(n)
    return 0
  }
  scalarDigits = demote(n.value)
  return -n.scale || 0
}

// ---------------------------------------------------------------------------
// Quantities
// ---------------------------------------------------------------------------

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
interface QuantityImpl extends Omit<Quantity<any>, "pipe"> {}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
class QuantityImpl extends internal.Value {
  readonly unit: Unit
  readonly digits: Digits
  readonly exponent: number
  constructor(unit: Unit, digits: Digits, exponent: number) {
    super()
    this.unit = unit
    this.digits = digits
    this.exponent = exponent
  }
  get amount(): BigDecimal.BigDecimal {
    return BigDecimal.make(toBigInt(this.digits), -this.exponent || 0)
  }
  get [TypeId]() {
    return variance
  }
  [Equal.symbol](that: unknown): boolean {
    return isQuantity(that) && Equivalence(this, that)
  }
  [Hash.symbol](): number {
    return hash(this)
  }
  override toString() {
    return `Quantity(${format(this)})`
  }
  toJSON() {
    return { _id: "Quantity", amount: BigDecimal.format(this.amount), unit: formatUnit(this.unit) }
  }
}

// Every quantity is made here, its value's exponent within ±2^50: the exponent of its normal form in the base unit
// (`exponent + scale`, plus the trailing zeros of the digits times the unit's numerator), so that equal values,
// however written, are made or refused alike, and sums of exponents stay safe integers
const unchecked = <D extends Exponents>(unit: Unit<D>, digits: Digits, exponent: number): Quantity<D> => {
  const k = exponent + unit.scale
  // Far inside the bound no count of trailing zeros can reach it: the normal form is only worked out near it
  if (k > halfExponent || k < -halfExponent) {
    // Zero has no magnitude: an exponent past the bound is brought back to it, the value unchanged
    if (signDigits(digits) === 0) {
      return new QuantityImpl(unit, 0, Math.sign(exponent) * Math.min(Math.abs(exponent), 2 * maximumExponent)) as any
    }
    checkValueExponent(unit as unknown as UnitImpl, digits, k)
  }
  return new QuantityImpl(unit, digits, exponent) as any
}

const halfExponent = 2 ** 49

const checkValueExponent = (unit: UnitImpl, digits: Digits, k: number): void => {
  if (Math.abs(k + trailingZeros(multiplyDigits(digits, unit.numerator))) <= maximumExponent) return
  throw new QuantityError({ message: `a value's exponent past ±${maximumExponent}` })
}

// The trailing zeros of nonzero digits, counted in their decimal text once
const trailingZeros = (d: Digits): number => {
  const text = String(d)
  let end = text.length
  while (end > 1 && text.charCodeAt(end - 1) === 48) end--
  return text.length - end
}

// Compares `self` with `that`, both read at their exponents in units of one dimension
const compareAt = (xd: Digits, xe: number, yd: Digits, ye: number): -1 | 0 | 1 => {
  // By sign, then by order of magnitude when they differ: amounts far apart compare at once, never aligned
  const sx = signDigits(xd)
  const sy = signDigits(yd)
  if (sx !== sy) return sx < sy ? -1 : 1
  if (sx === 0) return 0
  if (Math.abs(xe - ye) > 15) {
    const mx = digitCount(xd) + xe
    const my = digitCount(yd) + ye
    if (mx !== my) return (mx < my ? -sx : sx) as -1 | 1
  }
  alignAt(xd, xe, yd, ye)
  return compareDigits(alignedX, alignedY)
}

// About log10 of an amount's magnitude, 0 for 0 and ±1
const magnitudeLog = (d: Digits): number => {
  if (typeof d === "number") return d === 0 ? 0 : Math.log10(Math.abs(d))
  const text = (d < 0 ? -d : d).toString()
  return text.length - 1 + Math.log10(Number(`0.${text.slice(0, 15)}`) * 10)
}

// The number of decimal digits of an amount's magnitude
const digitCount = (d: Digits): number =>
  (typeof d === "number" ? String(Math.abs(d)) : (d < 0 ? -d : d).toString()).length

// Compares the values denoted by two quantities of one dimension
const compareValues = (self: QuantityImpl, that: QuantityImpl): -1 | 0 | 1 => {
  if (self === that) return 0
  const x = self.unit as UnitImpl
  const y = that.unit as UnitImpl
  if (x.decimal && y.decimal) {
    return compareAt(self.digits, self.exponent + x.scale, that.digits, that.exponent + y.scale)
  }
  // Factors cross-multiplied: positive denominators keep the order
  return compareAt(
    multiplyDigits(self.digits, demote(x.numerator * y.denominator)),
    self.exponent + x.scale,
    multiplyDigits(that.digits, demote(y.numerator * x.denominator)),
    that.exponent + y.scale
  )
}

let convertedDigits: Digits = 0

// `d × 10^e` in `from` expressed in `to`, of one dimension: the digits go to `convertedDigits`, the exponent is
// returned; undefined when the result has no finite decimal (a minute in hours is 1/60)
const convertDigits = (d: Digits, e: number, from: UnitImpl, to: UnitImpl): number | undefined => {
  const exponent = e + from.scale - to.scale
  if (from.decimal && to.decimal) {
    convertedDigits = d
    return exponent
  }
  return scaleDigits(d, exponent, from.numerator * to.denominator, from.denominator * to.numerator)
}

// `d × p / q × 10^e`, exactly: undefined when `q`, once reduced, has a prime factor other than 2 and 5 that
// does not divide `d`
const scaleDigits = (d: Digits, e: number, p: bigint, q: bigint): number | undefined => {
  const g = gcd(p, q)
  p /= g
  q /= g
  let x = toBigInt(d) * p
  let twos = 0
  let fives = 0
  while (q % BigInt(2) === BigInt(0)) {
    q /= BigInt(2)
    twos++
  }
  while (q % BigInt(5) === BigInt(0)) {
    q /= BigInt(5)
    fives++
  }
  if (q !== bigOne) {
    if (x % q !== BigInt(0)) return undefined
    x /= q
  }
  // Dividing by 2^twos × 5^fives is multiplying by its complement to 10^k, then shifting by k
  const k = Math.max(twos, fives)
  if (k > 0) x *= BigInt(2) ** BigInt(k - twos) * BigInt(5) ** BigInt(k - fives)
  convertedDigits = demote(x)
  return e - k
}

// Whether every amount in `from` has a finite decimal in `to`
const convertsExactly = (from: UnitImpl, to: UnitImpl): boolean => {
  if (from.decimal && to.decimal) return true
  let q = (from.denominator * to.numerator) / gcd(from.numerator * to.denominator, from.denominator * to.numerator)
  while (q % BigInt(2) === BigInt(0)) q /= BigInt(2)
  while (q % BigInt(5) === BigInt(0)) q /= BigInt(5)
  return q === bigOne
}

// The unit two quantities of one dimension are combined in: the first's when the other converts into it
// exactly, else the other's, else one whose factor divides both factors, so both convert exactly
const commonUnit = (x: UnitImpl, y: UnitImpl): UnitImpl => {
  if (x === y || convertsExactly(y, x)) return x
  if (convertsExactly(x, y)) return y
  const scale = Math.min(x.scale, y.scale)
  const nx = x.numerator * bigTen ** BigInt(x.scale - scale)
  const ny = y.numerator * bigTen ** BigInt(y.scale - scale)
  const lcm = x.denominator / gcd(x.denominator, y.denominator) * y.denominator
  return factoredUnit(x.dimension, scale, gcd(nx, ny), lcm) as UnitImpl
}

// The unit the last alignment was made in
let alignedUnit: Unit = one

// Aligns `self` and `that`, of one dimension, in their common unit (`alignedUnit`), checking the dimension;
// returns the common exponent
const alignIn = (self: QuantityImpl, that: QuantityImpl): number => {
  const unit = self.unit as UnitImpl
  const other = that.unit as UnitImpl
  if (unit !== other) {
    assertSameDimension(unit, other)
    if (!(unit.decimal && other.decimal)) return alignFactored(self, that, unit, other)
  }
  // One call site keeps the alignment inlined
  alignedUnit = unit
  return alignAt(self.digits, self.exponent, that.digits, exponentIn(that, unit))
}

const alignFactored = (self: QuantityImpl, that: QuantityImpl, unit: UnitImpl, other: UnitImpl): number => {
  const target = commonUnit(unit, other)
  alignedUnit = target
  // Exact by the choice of the unit
  const xe = convertDigits(self.digits, self.exponent, unit, target)!
  const xd = convertedDigits
  const ye = convertDigits(that.digits, that.exponent, other, target)!
  return alignAt(xd, xe, convertedDigits, ye)
}

// Aligns a quantum with `self`, checking that it is positive
// Aligns `self` and a quantum; undefined when the quantum is not positive
const alignQuantum = (self: QuantityImpl, quantum: QuantityImpl): number | undefined => {
  const e = alignIn(self, quantum)
  return signDigits(alignedY) > 0 ? e : undefined
}

// The exponent of `that`'s digits once expressed in `unit`
const exponentIn = (self: QuantityImpl, unit: Unit): number => self.exponent + self.unit.scale - unit.scale

let unalignedX: Digits = 0
let unalignedY: Digits = 0
// Both amounts' digits in one unit of their dimension, without aligning them: `self / that` is
// `unalignedX / unalignedY × 10^gap`, with the returned gap
const unalignedIn = (self: QuantityImpl, that: QuantityImpl): number => {
  const unit = self.unit as UnitImpl
  const other = that.unit as UnitImpl
  if (unit === other || (unit.decimal && other.decimal)) {
    if (unit !== other) assertSameDimension(unit, other)
    unalignedX = self.digits
    unalignedY = that.digits
    return self.exponent - exponentIn(that, unit)
  }
  assertSameDimension(unit, other)
  const target = commonUnit(unit, other)
  // Exact by the choice of the unit
  const xe = convertDigits(self.digits, self.exponent, unit, target)!
  unalignedX = convertedDigits
  const ye = convertDigits(that.digits, that.exponent, other, target)!
  unalignedY = convertedDigits
  return xe - ye
}

/**
 * Checks whether a value is a `Quantity`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isQuantity = (u: unknown): u is Quantity => hasProperty(u, TypeId)

/**
 * Creates a quantity from an amount and a unit.
 *
 * **Example** (Equal values in different units)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Equal, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const a = Quantity.make(BigDecimal.fromStringUnsafe("1.5"), Quantity.makeUnit(EUR, 3))
 * const b = Quantity.make(BigDecimal.fromBigInt(1500n), Quantity.makeUnit(EUR))
 *
 * Equal.equals(a, b) // => true
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const make: {
  <D extends Exponents>(unit: Unit<D>): (amount: BigDecimal.BigDecimal) => Quantity<D>
  <D extends Exponents>(amount: BigDecimal.BigDecimal, unit: Unit<D>): Quantity<D>
} = dual(
  2,
  (amount: BigDecimal.BigDecimal, unit: Unit): Quantity => unchecked(unit, demote(amount.value), -amount.scale || 0)
)

const mismatch = (self: Unit, that: Unit): QuantityError =>
  new QuantityError({
    message: `dimension mismatch: ${Dimension.format(self.dimension)} and ${Dimension.format(that.dimension)}`
  })

const assertSameDimension = (self: Unit, that: Unit): void => {
  if (!Dimension.Equivalence(self.dimension, that.dimension)) throw mismatch(self, that)
}

/**
 * Creates a type guard for quantities of a dimension.
 *
 * **When to use**
 *
 * Use with `Schema.refine` to decode quantities of a known dimension, or to
 * narrow values in a filter.
 *
 * **Example** (A schema for prices in euros)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Quantity, Schema } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const Price = Schema.QuantityFromString(Quantity.vocabulary({ EUR: {}, m: {} })).pipe(
 *   Schema.refine(Quantity.hasDimension(EUR))
 * )
 *
 * Quantity.format(Schema.decodeUnknownSync(Price)("12.5 EUR")) // => "12.5 EUR"
 * ```
 *
 * @see {@link refine} for a checked conversion
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const hasDimension = <D extends Exponents>(
  dimension: Dimension.Dimension<D>
) =>
(self: Quantity): self is Quantity<D> => Dimension.Equivalence(self.unit.dimension, dimension)

/**
 * Checks at runtime that a quantity has a dimension, restoring its
 * compile-time type, and fails with `QuantityError` otherwise.
 *
 * **When to use**
 *
 * Use when quantities read from text or decoded by a schema must be combined
 * with typed quantities.
 *
 * **Example** (Typing a parsed price)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Quantity, Result } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const parsed = Quantity.decodeUnsafe("12.5 EUR", Quantity.vocabulary({ EUR: {}, m: {} }))
 *
 * Result.isSuccess(Quantity.refine(parsed, EUR)) // => true
 * Result.isFailure(Quantity.refine(parsed, Dimension.make("m"))) // => true
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const refine: {
  <D extends Exponents>(
    dimension: Dimension.Dimension<D>
  ): (self: Quantity) => Result.Result<Quantity<D>, QuantityError>
  <D extends Exponents>(self: Quantity, dimension: Dimension.Dimension<D>): Result.Result<Quantity<D>, QuantityError>
} = dual(
  2,
  (self: Quantity, dimension: Dimension.Dimension): Result.Result<Quantity, QuantityError> =>
    Dimension.Equivalence(self.unit.dimension, dimension)
      ? Result.succeed(self)
      : Result.fail(mismatch(self.unit, uncheckedUnit(dimension, 0)))
)

/**
 * Checks at runtime that a unit has a dimension, restoring its compile-time
 * type, and fails with `QuantityError` otherwise.
 *
 * **When to use**
 *
 * Use when a unit read from text must be used with typed quantities, as in
 * `convert`.
 *
 * **Example** (Converting to a parsed unit)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity, Result } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const Billing = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
 * const thousands = Result.getOrThrow(Quantity.refineUnit(Result.getOrThrow(Quantity.parseUnit("k€", Billing)), EUR))
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("1250"), Billing.units["€"])
 *
 * const converted = Quantity.convert(price, thousands)
 * Quantity.isDefined(converted) && Quantity.format(converted) // => "1.25 EUR×10^3"
 * ```
 *
 * @see {@link refine} for quantities
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const refineUnit: {
  <D extends Exponents>(dimension: Dimension.Dimension<D>): (self: Unit) => Result.Result<Unit<D>, QuantityError>
  <D extends Exponents>(self: Unit, dimension: Dimension.Dimension<D>): Result.Result<Unit<D>, QuantityError>
} = dual(
  2,
  (self: Unit, dimension: Dimension.Dimension): Result.Result<Unit, QuantityError> =>
    Dimension.Equivalence(self.dimension, dimension)
      ? Result.succeed(self)
      : Result.fail(mismatch(self, uncheckedUnit(dimension, 0)))
)

/**
 * Expresses a quantity in another unit of the same dimension, exactly:
 * `"non-terminating"` when the amount has no finite decimal in that unit.
 *
 * **Details**
 *
 * Between units that differ by a power of ten (`k€` and `€`, `km` and `m`)
 * the conversion always succeeds. Other factors can leave an amount with no
 * finite decimal: 1 minute is 1/60 hour, so `convert` gives `"non-terminating"` rather
 * than rounding it. `convertRounded` rounds, explicitly. A unit of another
 * dimension is a compile-time error.
 *
 * **Gotchas**
 *
 * Quantities whose dimension is known only at runtime (typed with the wide
 * `Exponents`, as `decode` returns them) are refused at compile time: `refine`
 * them first. Only untyped code can pass two dimensions, a defect.
 *
 * **Example** (Converting kilo-euros to euros, and minutes to hours)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity, QuantitySI } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("1.25"), Quantity.makeUnit(EUR, 3))
 * const converted = Quantity.convert(price, Quantity.makeUnit(EUR))
 * Quantity.isDefined(converted) && Quantity.format(converted) // => "1250 EUR"
 *
 * const { min, h } = QuantitySI.units
 * Quantity.isDefined(Quantity.convert(Quantity.make(BigDecimal.fromBigInt(90n), min), h)) // => true
 * Quantity.convert(Quantity.make(BigDecimal.fromBigInt(1n), min), h) // => "non-terminating"
 * ```
 *
 * @see {@link convertRounded} to round to a number of decimals
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const convert: {
  <B extends Exponents>(
    unit: Unit<B>
  ): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Outcome<Quantity<A>, "non-terminating">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    unit: Unit<B> & SameAs<A, B>
  ): Outcome<Quantity<A>, "non-terminating">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A> & SameAs<B, A>,
    unit: Unit<B>
  ): Outcome<Quantity<A>, "non-terminating">
} = dual(2, (self: QuantityImpl, unit: Unit): Outcome<Quantity, "non-terminating"> => {
  assertSameDimension(self.unit, unit)
  const e = convertDigits(self.digits, self.exponent, self.unit as UnitImpl, unit as UnitImpl)
  return e === undefined ? "non-terminating" : unchecked(unit, convertedDigits, e)
})

/**
 * Expresses a quantity in another unit of the same dimension, rounded to
 * `scale` decimals with `mode`: the explicit way to convert an amount that
 * has no finite decimal in that unit.
 *
 * **Example** (Minutes in hours, to the hundredth)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, QuantitySI } from "effect"
 *
 * const { min: minute, h: hour } = QuantitySI.units
 * const ten = Quantity.make(BigDecimal.fromBigInt(10n), minute)
 *
 * BigDecimal.format(Quantity.convertRounded(ten, hour, { scale: 2, mode: "half-even" }).amount) // => "0.17"
 * ```
 *
 * @see {@link convert} for the exact conversion
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const convertRounded: {
  <B extends Exponents>(
    unit: Unit<B>,
    rounding: Rounding
  ): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A> & SameAs<B, A>,
    unit: Unit<B>,
    rounding: Rounding
  ): Quantity<A>
} = dual(
  3,
  (self: QuantityImpl, unit: Unit, rounding: Rounding) => {
    assertSameDimension(self.unit, unit)
    checkMode(rounding.mode)
    if (!Number.isSafeInteger(rounding.scale) || Math.abs(rounding.scale) > maximumShift) {
      invalid(`invalid rounding scale ${rounding.scale}: a safe integer within ±${maximumShift}`)
    }
    return unchecked(unit, roundedIn(self, unit as UnitImpl, rounding.scale, rounding.mode), -rounding.scale || 0)
  }
)

// `self` in `unit` as an exact, reduced fraction of integers, `n/d`
const fractionOf = (self: QuantityImpl, unit: UnitImpl): string => {
  const from = self.unit as UnitImpl
  const e = self.exponent + from.scale - unit.scale
  let n = toBigInt(self.digits) * from.numerator * unit.denominator
  let d = from.denominator * unit.numerator
  if (e >= 0) n *= bigTen ** BigInt(e)
  else d *= bigTen ** BigInt(-e)
  const g = gcd(n, d)
  return `${n / g}/${d / g}`
}

// The digits of `self` in `unit`, rounded to `scale` decimals
const roundedIn = (self: QuantityImpl, unit: UnitImpl, scale: number, mode: BigDecimal.RoundingMode): Digits => {
  const from = self.unit as UnitImpl
  const k = self.exponent + from.scale - unit.scale + scale
  if (from.decimal && unit.decimal) return divideShifted(self.digits, k, 1, mode)
  const p = from.numerator * unit.denominator
  const q = from.denominator * unit.numerator
  return divideShifted(multiplyDigits(self.digits, demote(p)), k, demote(q), mode)
}

// `self + sign × that`, in `self`'s unit
const add = (self: QuantityImpl, that: QuantityImpl, negate: boolean): Quantity => {
  const unit = self.unit as UnitImpl
  const other = that.unit as UnitImpl
  // Powers of ten: aligned here, in the first unit, with no register written
  if (unit === other || (unit.decimal && other.decimal)) {
    if (unit !== other) assertSameDimension(unit, other)
    const e = alignAt(self.digits, self.exponent, that.digits, exponentIn(that, unit))
    return unchecked(unit, addDigits(alignedX, negate ? negateDigits(alignedY) : alignedY), e)
  }
  const e = alignIn(self, that)
  return unchecked(alignedUnit, addDigits(alignedX, negate ? negateDigits(alignedY) : alignedY), e)
}

/**
 * Adds two quantities of the same dimension, in the unit of the first.
 *
 * **Gotchas**
 *
 * Quantities whose dimension is known only at runtime (typed with the wide
 * `Exponents`, as `decode` returns them) are refused at compile time: `refine`
 * them first. Only untyped code can pass two dimensions, a defect.
 *
 * **Example** (Adding euros to kilo-euros)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const a = Quantity.make(BigDecimal.fromBigInt(1n), Quantity.makeUnit(EUR, 3))
 * const b = Quantity.make(BigDecimal.fromBigInt(250n), Quantity.makeUnit(EUR))
 *
 * Quantity.format(Quantity.sum(a, b)) // => "1.25 EUR×10^3"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const sum: Binary<"quantity"> = dual(
  2,
  (self: Quantity, that: Quantity): Quantity => add(self as QuantityImpl, that as QuantityImpl, false)
)

/**
 * Subtracts a quantity from another of the same dimension, in the unit of
 * the first.
 *
 * **Gotchas**
 *
 * Quantities whose dimension is known only at runtime (typed with the wide
 * `Exponents`, as `decode` returns them) are refused at compile time: `refine`
 * them first. Only untyped code can pass two dimensions, a defect.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const subtract: Binary<"quantity"> = dual(
  2,
  (self: Quantity, that: Quantity): Quantity => add(self as QuantityImpl, that as QuantityImpl, true)
)

/**
 * Multiplies two quantities: amounts and units multiply.
 *
 * **Example** (A price per seat times seats)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const seat = Quantity.makeUnit(Dimension.make("seat"))
 * const price = Quantity.make(BigDecimal.fromBigInt(40n), Quantity.divideUnit(EUR, seat))
 * const seats = Quantity.make(BigDecimal.fromBigInt(12n), seat)
 *
 * Quantity.format(Quantity.multiply(price, seats)) // => "480 EUR"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const multiply: {
  <B extends Exponents>(
    that: Quantity<B>
  ): <A extends Exponents>(self: Quantity<A>) => Quantity<Dimension.Multiply<A, B>>
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B>): Quantity<Dimension.Multiply<A, B>>
} = dual(
  2,
  (self: Quantity, that: Quantity): Quantity =>
    unchecked(
      multiplyUnit(self.unit, that.unit),
      multiplyDigits((self as QuantityImpl).digits, (that as QuantityImpl).digits),
      (self as QuantityImpl).exponent + (that as QuantityImpl).exponent
    )
)

/**
 * Divides two quantities exactly: amounts and units divide.
 *
 * **Details**
 *
 * Never rounds, and has a value for every divisor but zero: the quotient's
 * amount is the amounts' quotient when that has a finite decimal (`1 km ÷
 * 4 h` is `0.25 km/h`), else the rest goes into the unit's factor (`1 km ÷
 * 3 min` is `1 km/min×1/3`). The value depends on the operands' values
 * alone, whatever units they are in: `convert` then gives it in the unit
 * wanted, exactly or `"non-terminating"`. Returns `"division-by-zero"` when
 * the divisor's amount is zero, and `"out-of-range"` when the unit's factor
 * would pass its bound.
 *
 * **Example** (Exact division)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity, QuantitySI } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const hundred = Quantity.make(BigDecimal.fromBigInt(100n), EUR)
 *
 * const eighth = Quantity.divide(hundred, Quantity.make(BigDecimal.fromBigInt(8n), Quantity.one))
 * Quantity.isDefined(eighth) && Quantity.format(eighth) // => "12.5 EUR"
 * const third = Quantity.divide(hundred, Quantity.make(BigDecimal.fromBigInt(3n), Quantity.one))
 * Quantity.isDefined(third) && Quantity.convert(third, EUR) // => "non-terminating"
 * Quantity.divide(hundred, Quantity.make(BigDecimal.fromBigInt(0n), Quantity.one)) // => "division-by-zero"
 *
 * // 1 km in 3 min is exactly 20 km/h
 * const { km, h, min } = QuantitySI.units
 * const speed = Quantity.divide(Quantity.make(BigDecimal.fromBigInt(1n), km), Quantity.make(BigDecimal.fromBigInt(3n), min))
 * const kmh = Quantity.divideUnit(km, h)
 * Quantity.isDefined(speed) && Quantity.equals(speed, Quantity.make(BigDecimal.fromBigInt(20n), kmh)) // => true
 * ```
 *
 * @see {@link divideRounded} to round the quotient explicitly
 * @see {@link split} and {@link allocate} to share an amount without losing any of it
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divide: {
  <B extends Exponents>(
    that: Quantity<B>
  ): <A extends Exponents>(
    self: Quantity<A>
  ) => Outcome<Quantity<Dimension.Divide<A, B>>, "division-by-zero" | "out-of-range">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    that: Quantity<B>
  ): Outcome<Quantity<Dimension.Divide<A, B>>, "division-by-zero" | "out-of-range">
} = dual(2, (self: QuantityImpl, that: QuantityImpl): Outcome<Quantity, "division-by-zero" | "out-of-range"> => {
  if (signDigits(that.digits) === 0) return "division-by-zero"
  const unit = divideUnit(self.unit, that.unit)
  const k = divideExactly(self.digits, that.digits)
  return k === undefined
    ? quotientIn(unit, self.digits, that.digits, self.exponent - that.exponent)
    : unchecked(unit, quotientDigits, self.exponent - that.exponent - k)
})

/**
 * Raises a quantity to an integer power: the amount, the unit and the
 * dimension are raised together (`(3 m)^2` is `9 m^2`).
 *
 * **Details**
 *
 * Exact like `divide`: a negative power is the inverse of the positive one,
 * what has no finite decimal in the unit's factor (`(3 m)^-1` is
 * `1 m^-1×1/3`), `"division-by-zero"` for a negative power of zero, and
 * `"out-of-range"` when the result passes its bounds. Any
 * quantity to the power `0` is the dimensionless `1`, zero included, as for
 * `bigint`.
 *
 * **Example** (The area of a square, and a frequency from a period)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, QuantitySI } from "effect"
 *
 * const { m, ms } = QuantitySI.units
 * const area = Quantity.pow(Quantity.make(BigDecimal.fromBigInt(3n), m), 2)
 * Quantity.isDefined(area) && Quantity.format(area) // => "9 m^2"
 * const frequency = Quantity.pow(Quantity.make(BigDecimal.fromBigInt(4n), ms), -1)
 * Quantity.isDefined(frequency) && Quantity.format(frequency) // => "0.25 s^-1×10^3"
 * Quantity.pow(Quantity.make(BigDecimal.fromBigInt(0n), ms), -1) // => "division-by-zero"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const pow: {
  <const N extends number>(
    n: N & IntegerLiteral<N, "quantities are raised to literal powers", "quantities are raised to integer powers">
  ): <A extends Exponents>(
    self: Quantity<A>
  ) => Outcome<Quantity<Dimension.Pow<A, N>>, "division-by-zero" | "out-of-range">
  <A extends Exponents, const N extends number>(
    self: Quantity<A>,
    n: N & IntegerLiteral<N, "quantities are raised to literal powers", "quantities are raised to integer powers">
  ): Outcome<Quantity<Dimension.Pow<A, N>>, "division-by-zero" | "out-of-range">
} = dual(
  2,
  (self: QuantityImpl, n: number): Outcome<Quantity, "division-by-zero" | "out-of-range"> => {
    if (!Number.isSafeInteger(n)) {
      throw new QuantityError({ message: `a quantity is raised to an integer power, not ${n}` })
    }
    if (n < 0 && signDigits(self.digits) === 0) return "division-by-zero"
    const k = Math.abs(n)
    // An exact power past a million digits is out of range, not computed for seconds
    // Its trailing zeros go to the exponent first: `10^k` is one digit, not k + 1
    const baseExponent = strip(self.digits, self.exponent)
    const exponent = baseExponent * k
    if (!Number.isSafeInteger(exponent)) return "out-of-range"
    if (k > 1 && magnitudeLog(strippedDigits) * k > maximumShift) return "out-of-range"
    // Square and multiply: about log2(k) products of digits
    let digits: Digits = 1
    let base: Digits = strippedDigits
    for (let e = k; e > 0; e = Math.floor(e / 2)) {
      if (e % 2 === 1) digits = multiplyDigits(digits, base)
      if (e > 1) base = multiplyDigits(base, base)
    }
    let unit: Unit
    try {
      unit = raiseUnit(self.unit, n)
    } catch (error) {
      // A unit whose factor is too large to raise exactly
      if (isQuantityError(error)) return "out-of-range"
      throw error
    }
    try {
      if (n >= 0) return unchecked(unit, digits, exponent)
      const shift = divideExactly(1, digits)
      return shift === undefined
        ? quotientIn(unit, 1, digits, -exponent)
        : unchecked(unit, quotientDigits, -exponent - shift)
    } catch (error) {
      // A value whose exponent passes the bound: the trailing zeros of the amount, raised
      if (isQuantityError(error)) return "out-of-range"
      throw error
    }
  }
)

/**
 * Divides two quantities, rounding the amount explicitly: amounts and units
 * divide.
 *
 * **Details**
 *
 * The amount keeps `scale` decimal places and is rounded by `mode`, in the
 * quotient's unit (the units divided), or in `unit` when given: decimals of a
 * named unit, as `1 km / 3 m` to 2 decimals of one is `333.33`, where the
 * quotient's unit `km/m` would keep `0.33` of its thousands. Returns
 * `"division-by-zero"` when the divisor's amount is zero.
 *
 * **Example** (A third of 100 €, to the cent)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const hundred = Quantity.make(BigDecimal.fromBigInt(100n), EUR)
 * const three = Quantity.make(BigDecimal.fromBigInt(3n), Quantity.one)
 *
 * const third = Quantity.divideRounded(hundred, three, { scale: 2, mode: "half-even" })
 * Quantity.isDefined(third) && Quantity.format(third) // => "33.33 EUR"
 *
 * // a share of one, to two decimals of the unit asked
 * const kiloEuro = Quantity.makeUnit(Dimension.make("EUR"), 3)
 * const share = Quantity.divideRounded(Quantity.make(BigDecimal.fromBigInt(1n), kiloEuro), hundred, {
 *   scale: 2,
 *   mode: "half-even",
 *   unit: Quantity.one
 * })
 * Quantity.isDefined(share) && Quantity.format(share) // => "10"
 * ```
 *
 * @see {@link divide} for the exact quotient
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divideRounded: {
  <B extends Exponents>(
    that: Quantity<B>,
    rounding: Rounding & { readonly unit?: Unit | undefined }
  ): <A extends Exponents>(
    self: Quantity<A>
  ) => Outcome<Quantity<Dimension.Divide<A, B>>, "division-by-zero" | "out-of-range">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    that: Quantity<B>,
    rounding: Rounding & { readonly unit?: Unit<Dimension.Divide<A, B>> | undefined }
  ): Outcome<Quantity<Dimension.Divide<A, B>>, "division-by-zero" | "out-of-range">
} = dual(
  3,
  (
    self: QuantityImpl,
    that: QuantityImpl,
    rounding: Rounding & { readonly unit?: Unit | undefined }
  ): Outcome<Quantity, "division-by-zero" | "out-of-range"> => {
    const scale = rounding.scale
    const quotient = divideUnit(self.unit, that.unit)
    const unit = rounding.unit
    if (unit !== undefined) assertSameDimension(quotient, unit)
    if (signDigits(that.digits) === 0) return "division-by-zero"
    if (!Number.isSafeInteger(scale)) return "out-of-range"
    checkMode(rounding.mode)
    if (unit === undefined || unit === quotient) {
      const digits = divideShifted(self.digits, self.exponent - that.exponent + scale, that.digits, rounding.mode)
      return unchecked(quotient, digits, -scale || 0)
    }
    // The exact quotient in the unit asked, rounded once: its factor over the quotient's moves into the digits
    const from = quotient as UnitImpl
    const to = unit as UnitImpl
    const k = self.exponent - that.exponent + from.scale - to.scale + scale
    const digits = divideShifted(
      multiplyDigits(self.digits, demote(from.numerator * to.denominator)),
      k,
      multiplyDigits(that.digits, demote(from.denominator * to.numerator)),
      rounding.mode
    )
    return unchecked(unit, digits, -scale || 0)
  }
)

/**
 * Negates the amount of a quantity.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const negate = <D extends Exponents>(self: Quantity<D>): Quantity<D> =>
  unchecked(
    self.unit,
    negateDigits((self as unknown as QuantityImpl).digits),
    (self as unknown as QuantityImpl).exponent
  )

/**
 * Returns the sign of a quantity's amount: `-1`, `0`, or `1`.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const sign = (self: Quantity): -1 | 0 | 1 => signDigits((self as QuantityImpl).digits)

/**
 * Checks whether a quantity is zero.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isZero = (self: Quantity): boolean => sign(self) === 0

/**
 * Checks whether a quantity is greater than zero.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isPositive = (self: Quantity): boolean => sign(self) > 0

/**
 * Checks whether a quantity is less than zero.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isNegative = (self: Quantity): boolean => sign(self) < 0

/**
 * Returns the absolute value of a quantity, in its unit; a quantity that is
 * not negative is returned as is.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const abs = <D extends Exponents>(self: Quantity<D>): Quantity<D> => sign(self) < 0 ? negate(self) : self

/**
 * Multiplies a quantity by an integer known at compile time, exactly,
 * keeping its unit.
 *
 * **Details**
 *
 * Each kind of factor has its own function, so that each takes one type and
 * does no checks: `times` an integer literal, `timesBigInt` a `bigint`,
 * `timesBigDecimal` a decimal, and `timesNumber` a `number` known only at
 * runtime, which may be `NaN`, infinite or fractional.
 *
 * **Example** (Twelve seats at 40 €)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const price = Quantity.make(BigDecimal.fromBigInt(40n), Quantity.makeUnit(Dimension.make("EUR")))
 *
 * Quantity.format(Quantity.times(price, 12)) // => "480 EUR"
 * ```
 *
 * @see {@link timesNumber} for a number known only at runtime
 * @see {@link timesBigDecimal} for a decimal factor
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const times: {
  <const N extends number>(factor: N & Factor<N>): <D extends Exponents>(self: Quantity<D>) => Quantity<D>
  <D extends Exponents, const N extends number>(self: Quantity<D>, factor: N & Factor<N>): Quantity<D>
} = dual(
  2,
  (self: QuantityImpl, factor: number): Quantity => {
    if (!Number.isSafeInteger(factor)) {
      throw new QuantityError({ message: `a quantity is multiplied by a safe integer, not ${factor}` })
    }
    return unchecked(self.unit, multiplyDigits(self.digits, factor), self.exponent)
  }
)

/**
 * Multiplies a quantity by a `bigint`, exactly, keeping its unit.
 *
 * **Example** (A large count)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const price = Quantity.make(BigDecimal.fromBigInt(2n), Quantity.makeUnit(Dimension.make("EUR")))
 *
 * Quantity.format(Quantity.timesBigInt(price, 123456789012345678901n)) // => "246913578024691357802 EUR"
 * ```
 *
 * @see {@link times} for an integer literal
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const timesBigInt: {
  (factor: bigint): <D extends Exponents>(self: Quantity<D>) => Quantity<D>
  <D extends Exponents>(self: Quantity<D>, factor: bigint): Quantity<D>
} = dual(
  2,
  (self: QuantityImpl, factor: bigint): Quantity =>
    unchecked(self.unit, multiplyDigits(self.digits, demote(factor)), self.exponent)
)

/**
 * Multiplies a quantity by a decimal, exactly, keeping its unit.
 *
 * **Example** (A rate of one and a half)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const hours = Quantity.make(BigDecimal.fromBigInt(8n), Quantity.makeUnit(Dimension.make("h")))
 *
 * Quantity.format(Quantity.timesBigDecimal(hours, BigDecimal.fromStringUnsafe("1.5"))) // => "12 h"
 * ```
 *
 * @see {@link times} for an integer literal
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const timesBigDecimal: {
  (factor: BigDecimal.BigDecimal): <D extends Exponents>(self: Quantity<D>) => Quantity<D>
  <D extends Exponents>(self: Quantity<D>, factor: BigDecimal.BigDecimal): Quantity<D>
} = dual(
  2,
  (self: QuantityImpl, factor: BigDecimal.BigDecimal): Quantity =>
    unchecked(self.unit, multiplyDigits(self.digits, demote(factor.value)), self.exponent - factor.scale)
)

/**
 * Multiplies a quantity by a `number` known only at runtime, exactly,
 * keeping its unit; `"out-of-domain"` when the number is `NaN` or infinite,
 * as no quantity is.
 *
 * **When to use**
 *
 * Use with a `number` read at runtime, such as a count from user input.
 *
 * **Gotchas**
 *
 * A fractional number is read through its shortest decimal form, so `0.1` is
 * one tenth; finding that form costs a conversion to text, many times the
 * cost of an integer factor. `timesBigDecimal` avoids it.
 *
 * **Example** (A factor read at runtime)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const price = Quantity.make(BigDecimal.fromBigInt(40n), Quantity.makeUnit(Dimension.make("EUR")))
 * const seats: number = JSON.parse("12")
 *
 * const total = Quantity.timesNumber(price, seats)
 * Quantity.isDefined(total) && Quantity.format(total) // => "480 EUR"
 * Quantity.timesNumber(price, Number.NaN) // => "out-of-domain"
 * ```
 *
 * @see {@link times} for an integer literal
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const timesNumber: {
  (factor: number): <D extends Exponents>(self: Quantity<D>) => Outcome<Quantity<D>, "out-of-domain">
  <D extends Exponents>(self: Quantity<D>, factor: number): Outcome<Quantity<D>, "out-of-domain">
} = dual(2, (self: QuantityImpl, factor: number): Outcome<Quantity, "out-of-domain"> => {
  const e = readScalar(factor)
  return e === undefined
    ? "out-of-domain"
    : unchecked(self.unit, multiplyDigits(self.digits, scalarDigits), self.exponent + e)
})

/**
 * Divides two quantities of one dimension into a plain number, exactly: a
 * quantity of the dimensionless unit.
 *
 * **Details**
 *
 * Never rounds, and every ratio has a value: `1 m / 3 m` is a third, held as
 * the amount `1` in a unit of factor `1/3`, as `divide` holds its quotients.
 * A ratio with a finite decimal is a plain decimal of `one`. Returns
 * `"division-by-zero"` when `that` is zero, and `"out-of-range"` when the
 * reduced denominator passes the bound of a unit's factor.
 *
 * **Example** (A share of a budget)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const spent = Quantity.make(BigDecimal.fromStringUnsafe("1.5"), Quantity.makeUnit(EUR, 3))
 * const budget = Quantity.make(BigDecimal.fromBigInt(6000n), Quantity.makeUnit(EUR))
 *
 * const share = Quantity.ratio(spent, budget)
 * Quantity.isDefined(share) && BigDecimal.format(share.amount) // => "0.25"
 *
 * // a third of the budget: exact, and its decimal only when asked for
 * const third = Quantity.ratio(Quantity.make(BigDecimal.fromBigInt(2000n), Quantity.makeUnit(EUR)), budget)
 * Quantity.isDefined(third) &&
 *   BigDecimal.format(Quantity.convertRounded(third, Quantity.one, { scale: 4, mode: "half-even" }).amount) // => "0.3333"
 * ```
 *
 * @see {@link ratioRounded} to round the ratio explicitly
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const ratio: Binary<"ratio"> = dual(2, (self: QuantityImpl, that: QuantityImpl) => {
  // The exponents' gap goes to the result's scale: aligning the amounts would cost its square in digits
  const gap = unalignedIn(self, that)
  if (signDigits(unalignedY) === 0) return "division-by-zero"
  const k = divideExactly(unalignedX, unalignedY)
  // A finite decimal: a plain decimal of `one`; else the reduced fraction, its denominator in the unit's factor
  return k === undefined ? quotientIn(one, unalignedX, unalignedY, gap) : unchecked(one, quotientDigits, gap - k)
})

/**
 * Divides two quantities of one dimension into a plain number with `scale`
 * decimal places, rounded by `mode`. Returns `"division-by-zero"` when `that`
 * is zero, and `"out-of-range"` for a scale that is not a safe integer.
 *
 * @see {@link ratio} for the exact ratio
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const ratioRounded: {
  <B extends Exponents>(
    that: Quantity<B>,
    rounding: Rounding
  ): <A extends Exponents>(
    self: Quantity<A> & SameAs<B, A>
  ) => Outcome<BigDecimal.BigDecimal, "division-by-zero" | "out-of-range">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    that: Quantity<B> & SameAs<A, B>,
    rounding: Rounding
  ): Outcome<BigDecimal.BigDecimal, "division-by-zero" | "out-of-range">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A> & SameAs<B, A>,
    that: Quantity<B>,
    rounding: Rounding
  ): Outcome<BigDecimal.BigDecimal, "division-by-zero" | "out-of-range">
} = dual(
  3,
  (
    self: QuantityImpl,
    that: QuantityImpl,
    rounding: Rounding
  ): Outcome<BigDecimal.BigDecimal, "division-by-zero" | "out-of-range"> => {
    const scale = rounding.scale
    if (!Number.isSafeInteger(scale)) return "out-of-range"
    const gap = unalignedIn(self, that)
    if (signDigits(unalignedY) === 0) return "division-by-zero"
    checkMode(rounding.mode)
    return BigDecimal.make(toBigInt(divideShifted(unalignedX, gap + scale, unalignedY, rounding.mode)), scale)
  }
)

// The truncated quotient and the remainder, typed without the compile-time dimension check (checked at runtime)
const quotientAndRemainder = (
  self: QuantityImpl,
  that: QuantityImpl
): Outcome<readonly [bigint, Quantity], "division-by-zero"> => {
  const e = alignIn(self, that)
  const x = alignedX
  const y = alignedY
  if (signDigits(y) === 0) return "division-by-zero"
  const q = divideDigits(x, y, "to-zero")
  return [toBigInt(q), unchecked(alignedUnit, addDigits(x, negateDigits(multiplyDigits(q, y))), e)] as const
}

/**
 * Divides a quantity by another of the same dimension into a whole quotient
 * and a remainder, without rounding.
 *
 * **Details**
 *
 * The quotient is truncated toward zero, so `self = quotient × that +
 * remainder`, the remainder is smaller than `that` and has the sign of
 * `self`, and it is written in the unit a sum of the two would be (`self`'s
 * when `that` converts into it exactly). Returns `"division-by-zero"` when
 * `that` is zero.
 *
 * **Example** (How many 5 € vouchers in 23 €)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const result = Quantity.divideAndRemainder(
 *   Quantity.make(BigDecimal.fromBigInt(23n), EUR),
 *   Quantity.make(BigDecimal.fromBigInt(5n), EUR)
 * )
 *
 * Quantity.isDefined(result) && [result[0], Quantity.format(result[1])] // => [4n, "3 EUR"]
 * ```
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divideAndRemainder: Binary<"quotient"> = dual(2, quotientAndRemainder)

/**
 * Splits a quantity into whole amounts of decreasing units and an exact
 * rest in the last: `90 min` in hours and minutes is `1 h` and `30 min`,
 * `70 in` in feet and inches `5 ft` and `10 in`. `"out-of-domain"` when the
 * units do not decrease, `"non-terminating"` when the rest has no finite
 * decimal in the last unit.
 *
 * **Details**
 *
 * Every part has the sign of the quantity, and the parts sum back to it
 * exactly. A codec reading `compound` amounts reads the parts written one
 * after the other.
 *
 * **Example** (A duration in hours and minutes)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, QuantitySI } from "effect"
 *
 * const { h, min, s } = QuantitySI.units
 * const time = Quantity.make(BigDecimal.fromBigInt(5430n), s)
 *
 * const parts = Quantity.decompose(time, [h, min, s])
 * Quantity.isDefined(parts) && parts.map((p) => p.amount.value) // => [1n, 30n, 30n]
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const decompose: {
  <B extends Exponents>(
    units: readonly [Unit<B>, ...Array<Unit<B>>]
  ): <A extends Exponents>(
    self: Quantity<A> & SameAs<B, A>
  ) => Outcome<[Quantity<A>, ...Array<Quantity<A>>], "out-of-domain" | "non-terminating">
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A> & SameAs<B, A>,
    units: readonly [Unit<B>, ...Array<Unit<B>>]
  ): Outcome<[Quantity<A>, ...Array<Quantity<A>>], "out-of-domain" | "non-terminating">
} = dual(
  2,
  (self: QuantityImpl, units: ReadonlyArray<Unit>): Outcome<Array<Quantity>, "out-of-domain" | "non-terminating"> => {
    const parts: Array<Quantity> = []
    let rest: QuantityImpl = self
    for (let i = 0; i < units.length; i++) {
      const unit = units[i]
      assertSameDimension(self.unit, unit)
      const oneOf = unchecked(unit, 1, 0) as QuantityImpl
      if (i > 0 && compareValues(unchecked(units[i - 1], 1, 0) as QuantityImpl, oneOf) <= 0) return "out-of-domain"
      if (i === units.length - 1) {
        const e = convertDigits(rest.digits, rest.exponent, rest.unit as UnitImpl, unit as UnitImpl)
        if (e === undefined) return "non-terminating"
        parts.push(unchecked(unit, convertedDigits, e))
      } else {
        const e = alignIn(rest, oneOf)
        const whole = divideDigits(alignedX, alignedY, "to-zero")
        const restUnit = alignedUnit
        parts.push(unchecked(unit, whole, 0))
        rest = unchecked(
          restUnit,
          addDigits(alignedX, negateDigits(multiplyDigits(whole, alignedY))),
          e
        ) as QuantityImpl
      }
    }
    return parts
  }
)

/**
 * The remainder of the division of a quantity by another of the same
 * dimension, with the sign of the first, in the unit of the finer;
 * `"division-by-zero"` when the divisor is zero.
 *
 * **Example** (What is left after whole boxes)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const kg = Quantity.makeUnit(Dimension.make("kg"))
 * const stock = Quantity.make(BigDecimal.fromStringUnsafe("17.5"), kg)
 * const box = Quantity.make(BigDecimal.fromBigInt(4n), kg)
 *
 * const rest = Quantity.remainder(stock, box)
 * Quantity.isDefined(rest) && Quantity.format(rest) // => "1.5 kg"
 * ```
 *
 * @see {@link divideAndRemainder} for the quotient too
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const remainder: Binary<"remainder"> = dual(
  2,
  (self: QuantityImpl, that: QuantityImpl) => {
    const result = quotientAndRemainder(self, that)
    return typeof result === "string" ? result : result[1]
  }
)

/**
 * Rounds a quantity to a multiple of a quantum of the same dimension, by an
 * explicit mode, keeping its unit.
 *
 * **When to use**
 *
 * Use to round to the cent, to 5 cents for cash, or to a 15-minute billing
 * step: the quantum is the step, in any unit of the dimension.
 *
 * **Gotchas**
 *
 * The mode is required: no rounding happens implicitly. Returns
 * `"out-of-domain"` when the quantum is not positive.
 *
 * **Example** (Rounding to the cent)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), EUR)
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("2.345"), EUR)
 *
 * const rounded = Quantity.round(price, { quantum: cent, mode: "half-even" })
 * Quantity.isDefined(rounded) && Quantity.format(rounded) // => "2.34 EUR"
 * ```
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const round: WithOptions<"round", "rounded"> = dual(
  2,
  (self: QuantityImpl, options: { readonly quantum: Quantity; readonly mode: BigDecimal.RoundingMode }) => {
    const e = alignQuantum(self, options.quantum as QuantityImpl)
    if (e === undefined) return "out-of-domain"
    const quantum = alignedY
    checkMode(options.mode)
    return unchecked(alignedUnit, multiplyDigits(divideDigits(alignedX, quantum, options.mode), quantum), e)
  }
)

const roundBy = (mode: BigDecimal.RoundingMode) =>
(
  self: QuantityImpl,
  quantum: QuantityImpl
): Outcome<Quantity, "out-of-domain"> => {
  const e = alignQuantum(self, quantum)
  if (e === undefined) return "out-of-domain"
  const step = alignedY
  return unchecked(alignedUnit, multiplyDigits(divideDigits(alignedX, step, mode), step), e)
}

/**
 * Rounds a quantity down to a multiple of a quantum of the same dimension,
 * toward negative infinity, keeping its unit; `"out-of-domain"` when the quantum is not
 * positive.
 *
 * **Example** (Whole hours worked)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const h = Quantity.makeUnit(Dimension.make("h"))
 * const hour = Quantity.make(BigDecimal.fromBigInt(1n), h)
 *
 * const worked = Quantity.make(BigDecimal.fromStringUnsafe("7.8"), h)
 * const billed = Quantity.floor(worked, hour)
 * Quantity.isDefined(billed) && Quantity.format(billed) // => "7 h"
 * ```
 *
 * @see {@link round} for any rounding mode
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const floor: Binary<"rounded"> = dual(2, roundBy("floor"))

/**
 * Rounds a quantity up to a multiple of a quantum of the same dimension,
 * toward positive infinity, keeping its unit; `"out-of-domain"` when the quantum is not
 * positive.
 *
 * **Example** (Billing started quarters of an hour)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const min = Quantity.makeUnit(Dimension.make("min"))
 * const quarter = Quantity.make(BigDecimal.fromBigInt(15n), min)
 *
 * const call = Quantity.make(BigDecimal.fromBigInt(31n), min)
 * const billed = Quantity.ceil(call, quarter)
 * Quantity.isDefined(billed) && Quantity.format(billed) // => "45 min"
 * ```
 *
 * @see {@link round} for any rounding mode
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const ceil: Binary<"rounded"> = dual(2, roundBy("ceil"))

/**
 * Rounds a quantity toward zero to a multiple of a quantum of the same
 * dimension, keeping its unit; `"out-of-domain"` when the quantum is not
 * positive.
 *
 * **Example** (Dropping fractions of a cent)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), EUR)
 *
 * const refund = Quantity.make(BigDecimal.fromStringUnsafe("-2.349"), EUR)
 * const truncated = Quantity.truncate(refund, cent)
 * Quantity.isDefined(truncated) && Quantity.format(truncated) // => "-2.34 EUR"
 * ```
 *
 * @see {@link round} for any rounding mode
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const truncate: Binary<"rounded"> = dual(2, roundBy("to-zero"))

// Shares `self`, a whole number of quanta, by integer ratios (largest remainder method)
const allocateIn = (
  self: QuantityImpl,
  ratios: ReadonlyArray<number | bigint>,
  quantum: QuantityImpl
): Outcome<Array<Quantity>, "out-of-domain"> => {
  const e = alignQuantum(self, quantum)
  if (e === undefined) return "out-of-domain"
  const unit = alignedUnit
  const x = alignedX
  const step = alignedY
  const units = divideDigits(x, step, "to-zero")
  if (compareDigits(multiplyDigits(units, step), x) !== 0) return "out-of-domain"
  const n = ratios.length
  const weights: Array<Digits> = new Array(n)
  let total: Digits = 0
  for (let i = 0; i < n; i++) {
    const r = ratios[i]
    if (typeof r === "bigint" ? r < BigInt(0) : !(Number.isSafeInteger(r) && r >= 0)) return "out-of-domain"
    weights[i] = typeof r === "bigint" ? demote(r) : r + 0
    total = addDigits(total, weights[i])
  }
  // Weights that are all zero (or none) distribute nothing: outside the domain
  if (signDigits(total) === 0) return "out-of-domain"
  const negative = signDigits(units) < 0
  const size = negative ? negateDigits(units) : units
  const shares: Array<Digits> = new Array(n)
  const rests: Array<Digits> = new Array(n)
  let left = size
  for (let i = 0; i < n; i++) {
    const exact = multiplyDigits(size, weights[i])
    shares[i] = divideDigits(exact, total, "to-zero")
    rests[i] = addDigits(exact, negateDigits(multiplyDigits(shares[i], total)))
    left = addDigits(left, negateDigits(shares[i]))
  }
  // Fewer quanta are left than parts: one more to each of the largest remainders, ties to the first
  if (signDigits(left) > 0) {
    const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => compareDigits(rests[j], rests[i]) || i - j)
    for (let k = 0; k < Number(left); k++) shares[order[k]] = addDigits(shares[order[k]], 1)
  }
  return shares.map((share) => unchecked(unit, multiplyDigits(negative ? negateDigits(share) : share, step), e))
}

/**
 * Shares a quantity by integer ratios into parts that are whole numbers of a
 * quantum and sum back to it exactly.
 *
 * **When to use**
 *
 * Use to split a cost pro rata (by seats, by days, by percentages written as
 * integers) without losing or creating a cent.
 *
 * **Details**
 *
 * Each part gets the quanta of its share rounded down; the quanta left over
 * go one each to the parts with the largest remainders, ties to the first.
 * Parts are written in `self`'s unit and have its sign. No other rounding
 * happens.
 *
 * **Gotchas**
 *
 * Returns `"out-of-domain"` when the quantum is not positive, when `self` is
 * not a whole number of quanta (`round` it first), or when a ratio is not a
 * non-negative integer, or when the ratios sum to zero (none, or all zero:
 * they distribute nothing).
 *
 * **Example** (Sharing 100 € in 3 : 2 : 1, to the cent)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), EUR)
 * const total = Quantity.make(BigDecimal.fromBigInt(100n), EUR)
 *
 * const shares = Quantity.allocate(total, { ratios: [3, 2, 1], quantum: cent })
 * Quantity.isDefined(shares) && shares.map(Quantity.format) // => ["50 EUR", "33.33 EUR", "16.67 EUR"]
 * ```
 *
 * @see {@link split} for equal parts
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const allocate: WithOptions<"allocate", "allocated"> = dual(
  2,
  (self: QuantityImpl, options: { readonly ratios: ReadonlyArray<number | bigint>; readonly quantum: Quantity }) =>
    allocateIn(self, options.ratios, options.quantum as QuantityImpl)
)

// The most parts `split` makes: one quantity per part, so past it the result alone would exhaust memory
const maximumParts = 1_000_000

/**
 * Splits a quantity into equal parts that are whole numbers of a quantum and
 * sum back to it exactly; the first parts take the quanta left over.
 *
 * **Example** (100 € in three)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), EUR)
 * const total = Quantity.make(BigDecimal.fromBigInt(100n), EUR)
 *
 * const parts = Quantity.split(total, { parts: 3, quantum: cent })
 * Quantity.isDefined(parts) && parts.map(Quantity.format) // => ["33.34 EUR", "33.33 EUR", "33.33 EUR"]
 * ```
 *
 * @see {@link allocate} for the details and the errors
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const split: WithOptions<"split", "allocated"> = dual(
  2,
  (self: QuantityImpl, options: { readonly parts: number; readonly quantum: Quantity }) => {
    const parts = options.parts
    if (!Number.isSafeInteger(parts) || parts < 1 || parts > maximumParts) return "out-of-domain"
    return allocateIn(self, Array.from({ length: parts }, () => 1), options.quantum as QuantityImpl)
  }
)

/**
 * Cuts a quantity into consecutive bands at increasing breakpoints of the
 * same dimension, as in tiered pricing or tax brackets.
 *
 * **Details**
 *
 * With breakpoints `b1 < b2 < … < bn`, the bands are `[0, b1]`, `[b1, b2]`,
 * …, and above `bn`: the result has `n + 1` parts, each filled only once the
 * previous ones are full, summing back to `self` exactly. A negative quantity
 * fills the same bands with negative parts. Parts are written in `self`'s
 * unit. No rounding happens.
 *
 * **Gotchas**
 *
 * Returns `"out-of-domain"` when the breakpoints are not positive and
 * strictly increasing.
 *
 * **Example** (Brackets at 10 000 € and 20 000 €)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const euros = (n: bigint) => Quantity.make(BigDecimal.fromBigInt(n), EUR)
 *
 * const bands = Quantity.partition(euros(25000n), { breakpoints: [euros(10000n), euros(20000n)] })
 * Quantity.isDefined(bands) && bands.map(Quantity.format) // => ["10000 EUR", "10000 EUR", "5000 EUR"]
 * ```
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const partition: WithOptions<"partition", "partitioned"> = dual(
  2,
  (
    self: QuantityImpl,
    options: { readonly breakpoints: ReadonlyArray<Quantity> }
  ): Outcome<Array<Quantity>, "out-of-domain"> => {
    const unit = self.unit
    const negative = sign(self) < 0
    const x = (negative ? negate(self) : self) as QuantityImpl
    const zero = unchecked(unit, 0, 0) as QuantityImpl
    // Within one dimension: the smaller, the larger, the difference
    const low = (a: QuantityImpl, b: QuantityImpl) => compareSame(a, b) <= 0 ? a : b
    const high = (a: QuantityImpl, b: QuantityImpl) => compareSame(a, b) >= 0 ? a : b
    const minus = (a: QuantityImpl, b: QuantityImpl) => add(a, b, true) as QuantityImpl
    const parts: Array<Quantity> = []
    let lower = zero
    for (const breakpoint of options.breakpoints as ReadonlyArray<QuantityImpl>) {
      assertSameDimension(breakpoint.unit, unit)
      // In `self`'s unit when exact, so the bands share it
      const e = convertDigits(breakpoint.digits, breakpoint.exponent, breakpoint.unit as UnitImpl, unit as UnitImpl)
      const upper = e === undefined ? breakpoint : unchecked(unit, convertedDigits, e) as QuantityImpl
      if (compareValues(upper, lower) <= 0) return "out-of-domain"
      parts.push(high(minus(low(x, upper), lower), zero))
      lower = upper
    }
    parts.push(high(minus(x, lower), zero))
    return negative ? parts.map(negate) : parts
  }
)

/**
 * Scales a quantity by `part / whole` and rounds the result once, to a
 * multiple of a quantum, by an explicit mode; the unit is kept.
 *
 * **When to use**
 *
 * Use to charge a monthly price for some of its days: computing
 * `self × part / whole` before rounding avoids rounding twice.
 *
 * **Gotchas**
 *
 * Returns `"division-by-zero"` when `whole` is zero, and `"out-of-domain"`
 * when the quantum is not positive or `part` or `whole` is not a finite
 * number.
 *
 * **Example** (Ten days of a 30 € month of 31 days)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const monthly = Quantity.make(BigDecimal.fromBigInt(30n), EUR)
 * const cent = Quantity.make(BigDecimal.fromStringUnsafe("0.01"), EUR)
 *
 * const tenDays = Quantity.prorate(monthly, { part: 10, whole: 31, quantum: cent, mode: "half-even" })
 * Quantity.isDefined(tenDays) && Quantity.format(tenDays) // => "9.68 EUR"
 * ```
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const prorate: WithOptions<"prorate", "prorated"> = dual(
  2,
  (
    self: QuantityImpl,
    options: {
      readonly part: Scalar
      readonly whole: Scalar
      readonly quantum: Quantity
      readonly mode: BigDecimal.RoundingMode
    }
  ): Outcome<Quantity, "division-by-zero" | "out-of-domain"> => {
    const pe = readScalar(options.part)
    const pd = scalarDigits
    const we = readScalar(options.whole)
    const wd = scalarDigits
    if (pe === undefined || we === undefined) return "out-of-domain"
    if (signDigits(wd) === 0) return "division-by-zero"
    const e = alignQuantum(self, options.quantum as QuantityImpl)
    if (e === undefined) return "out-of-domain"
    const step = alignedY
    checkMode(options.mode)
    const k = divideShifted(multiplyDigits(alignedX, pd), pe - we, multiplyDigits(step, wd), options.mode)
    return unchecked(alignedUnit, multiplyDigits(k, step), e)
  }
)

/**
 * Reducer that multiplies quantities, starting from `1` in the unit `one`.
 *
 * **Details**
 *
 * The dimension of the product depends on the values, so it is known only
 * at runtime.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const ReducerMultiply: Reducer.Reducer<Quantity> = Reducer.make<Quantity>(
  (self, that) => multiply(self, that),
  unchecked(one, 1, 0),
  // Accumulates in locals: one quantity is allocated for the whole collection
  (collection) => {
    let unit: Unit = one
    let digits: Digits = 1
    let exponent = 0
    const values = Array.isArray(collection) ? collection : Array.from(collection)
    for (let i = 0; i < values.length; i++) {
      const q = values[i] as QuantityImpl
      unit = multiplyUnit(unit, q.unit)
      digits = multiplyDigits(digits, q.digits)
      exponent += q.exponent
    }
    return unchecked(unit, digits, exponent)
  }
)

/**
 * Creates a reducer that adds quantities of one dimension, starting from `0`
 * in the given unit; `combineAll` returns the total in that unit.
 *
 * **Gotchas**
 *
 * Combining a value of another dimension, which only untyped code can pass,
 * is a defect.
 *
 * **Example** (Totalling prices)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const prices = [1n, 2n, 3n].map((n) => Quantity.make(BigDecimal.fromBigInt(n), EUR))
 *
 * Quantity.format(Quantity.makeReducerSum(EUR).combineAll(prices)) // => "6 EUR"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const makeReducerSum = <D extends Exponents>(unit: Unit<D>): Reducer.Reducer<Quantity<D>> =>
  Reducer.make<Quantity<D>>(
    (self, that) => add(self as unknown as QuantityImpl, that as unknown as QuantityImpl, false) as Quantity<D>,
    unchecked(unit, 0, 0),
    // Accumulates in locals: one quantity is allocated for the whole collection
    (collection) => {
      const values = (Array.isArray(collection) ? collection : Array.from(collection)) as ReadonlyArray<QuantityImpl>
      try {
        return sumInto(unit, values)
      } catch (error) {
        // Refused for amounts too far apart: summed again by clusters of nearby exponents, the clusters that cancel
        // left out, so the sum is refused only when its exact value is too wide to hold, in any order of the terms
        if (!isQuantityError(error) || values.length < 3) throw error
        return sumByClusters(unit, values)
      }
    }
  )

// The exponent of a quantity's amount in its dimension's base unit, near enough to cluster amounts by
const magnitudeOf = (q: QuantityImpl): number => q.exponent + q.unit.scale

// A sum taken cluster by cluster: amounts sorted by exponent, a new cluster wherever two are further apart than an
// exact sum aligns; each cluster summed, those summing to zero dropped, the others summed
const sumByClusters = <D extends Exponents>(unit: Unit<D>, values: ReadonlyArray<QuantityImpl>): Quantity<D> => {
  const sorted = [...values].sort((x, y) => magnitudeOf(x) - magnitudeOf(y))
  const sums: Array<QuantityImpl> = []
  let start = 0
  for (let i = 1; i <= sorted.length; i++) {
    if (i === sorted.length || magnitudeOf(sorted[i]) - magnitudeOf(sorted[i - 1]) > maximumShift) {
      const sum = sumInto(unit, sorted.slice(start, i)) as unknown as QuantityImpl
      if (signDigits(sum.digits) !== 0) sums.push(sum)
      start = i
    }
  }
  return sums.length === 0 ? unchecked(unit, 0, 0) : sumInto(unit, sums)
}

// The sum of quantities in `unit`, accumulated in locals
const sumInto = <D extends Exponents>(unit: Unit<D>, values: ReadonlyArray<QuantityImpl>): Quantity<D> => {
  const target = unit as unknown as UnitImpl
  // Fast path: plain-number digits, aligned by powers of ten while they stay safe integers
  let digits: Digits = 0
  let exponent = 0
  let i = 0
  if (
    values.length > 0 && target.decimal && (values[0].unit as UnitImpl).decimal
  ) {
    const first = values[0]
    if (first.unit !== unit) assertSameDimension(unit, first.unit)
    exponent = exponentIn(first, unit)
    let acc = 0
    for (; i < values.length; i++) {
      const q = values[i]
      let d = q.digits
      if (typeof d !== "number") break
      let e: number
      if (q.unit === unit) e = q.exponent
      else if (q.unit.dimension === unit.dimension && (q.unit as UnitImpl).decimal) {
        e = q.exponent + q.unit.scale - unit.scale
      } else break
      if (e !== exponent) {
        if (e > exponent) {
          if (e - exponent > 15) break
          d = d * powersOfTen[e - exponent]
          if (!Number.isSafeInteger(d)) break
        } else {
          if (exponent - e > 15) break
          const scaled = acc * powersOfTen[exponent - e]
          if (!Number.isSafeInteger(scaled)) break
          acc = scaled
          exponent = e
        }
      }
      const r = acc + d
      if (!Number.isSafeInteger(r)) break
      acc = r
    }
    digits = acc
  }
  // General path: align exponents, widen to bigint when needed
  for (; i < values.length; i++) {
    const q = values[i]
    if (q.unit !== unit) assertSameDimension(unit, q.unit)
    // A unit with a factor: the rest summed by `add`, in the common unit
    if (!((q.unit as UnitImpl).decimal && target.decimal)) {
      let acc = unchecked(unit, digits, exponent) as unknown as QuantityImpl
      for (; i < values.length; i++) acc = add(acc, values[i], false) as QuantityImpl
      return acc as unknown as Quantity<D>
    }
    // Aligned as two amounts are: a zero total takes the next amount's exponent, however far
    exponent = alignAt(digits, exponent, q.digits, exponentIn(q, unit))
    digits = addDigits(alignedX, alignedY)
  }
  return unchecked(unit, digits, exponent)
}
/**
 * Sums a non-empty collection of quantities of one dimension, in the unit of
 * the first: one quantity allocated for the whole collection.
 *
 * **Details**
 *
 * The collection is non-empty, so that its sum has a unit; `makeReducerSum`
 * sums any collection, empty included, in a unit given.
 *
 * **Example** (A basket)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const euros = (amount: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), Quantity.makeUnit(EUR))
 *
 * Quantity.format(Quantity.sumAll([euros("12.5"), euros("7.25"), euros("0.25")])) // => "20 EUR"
 * ```
 *
 * @see {@link makeReducerSum} for collections that may be empty
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const sumAll = <D extends Exponents>(
  collection: readonly [Quantity<D>, ...Array<Quantity<D>>] & SameAs<D, D>
): Quantity<D> => makeReducerSum(collection[0].unit).combineAll(collection)

/**
 * Computes the structural hash of a quantity, consistent with `Equivalence`:
 * equal values hash equally, whatever unit or digits they are written with.
 *
 * **When to use**
 *
 * Use when you index many freshly computed quantities yourself, for example in
 * a `Map<number, …>` of buckets. `Hash.hash` gives the same number but also
 * records every object it sees in a weak cache, which costs time and garbage
 * collector work for short-lived values; this function does neither.
 *
 * **Example** (Hashing a quantity directly)
 *
 * ```ts
 * import { BigDecimal, Dimension, Hash, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const a = Quantity.make(BigDecimal.fromStringUnsafe("1.5"), Quantity.makeUnit(EUR, 3))
 * const b = Quantity.make(BigDecimal.fromStringUnsafe("1500"), Quantity.makeUnit(EUR))
 *
 * console.log(Quantity.hash(a) === Quantity.hash(b)) // true
 * console.log(Quantity.hash(a) === Hash.hash(a)) // true
 * ```
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const hash = (self: Quantity): number => {
  const impl = self as QuantityImpl
  // The value in its canonical form, so equal values hash equally: for a power of ten, the value in the base unit
  const decimal = (impl.unit as UnitImpl).decimal
  const e = decimal ? strip(impl.digits, impl.exponent + impl.unit.scale) : canonical(impl)
  const d = strippedDigits
  const h = typeof d === "number" ? Hash.number(d) : Hash.string(d.toString())
  const c = Hash.combine(h, e)
  // An interned dimension carries its hash: no trip through `Hash.hash` and its cache
  const dimension = (self.unit.dimension as unknown as { readonly hash: number }).hash
  return Hash.combine(
    dimension,
    decimal || canonicalDenominator === bigOne ? c : Hash.combine(c, Hash.string(`${canonicalDenominator}`))
  )
}

let canonicalDenominator: bigint = bigOne

// The value of `self` as `n / canonicalDenominator × 10^e` in the base unit, with `n` (in `strippedDigits`)
// without trailing zeros and the denominator reduced and coprime to 10: one form per value. A unit that is a
// power of ten gives the denominator 1, the value in the base unit
const canonical = (self: QuantityImpl): number => {
  const unit = self.unit as UnitImpl
  canonicalDenominator = bigOne
  if (unit.decimal) return strip(self.digits, self.exponent + unit.scale)
  let n = toBigInt(self.digits) * unit.numerator
  let d = unit.denominator
  if (n === BigInt(0)) return strip(0, 0)
  const g = gcd(n, d)
  n /= g
  d /= g
  let twos = 0
  let fives = 0
  while (d % BigInt(2) === BigInt(0)) {
    d /= BigInt(2)
    twos++
  }
  while (d % BigInt(5) === BigInt(0)) {
    d /= BigInt(5)
    fives++
  }
  const k = Math.max(twos, fives)
  if (k > 0) n *= BigInt(2) ** BigInt(k - twos) * BigInt(5) ** BigInt(k - fives)
  canonicalDenominator = d
  return strip(demote(n), self.exponent + unit.scale - k)
}

/**
 * Provides equivalence by denoted value: same dimension and equal amounts
 * once expressed in one unit.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Equivalence: Equ.Equivalence<Quantity> = Equ.make((self, that) =>
  self === that ||
  (Dimension.Equivalence(self.unit.dimension, that.unit.dimension) &&
    compareValues(self as QuantityImpl, that as QuantityImpl) === 0)
)

/**
 * Checks whether two quantities denote the same value.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const equals: {
  (that: Quantity): (self: Quantity) => boolean
  (self: Quantity, that: Quantity): boolean
} = dual(2, Equivalence)

/**
 * Orders quantities by dimension, then by denoted value.
 *
 * **Details**
 *
 * Within one dimension the order is by value whatever the units (`999 €` is
 * less than `1 k€`). Across dimensions it follows `Dimension.Order`, which
 * only makes sorting mixed collections deterministic. The order agrees with
 * `Equivalence`.
 *
 * @see {@link isLessThan} for comparisons checked to share a dimension
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Order: order.Order<Quantity> = order.make((self, that) =>
  Dimension.Order(self.unit.dimension, that.unit.dimension) || compareValues(self as QuantityImpl, that as QuantityImpl)
)

// One instance shared by every dimension, typed per dimension: sound for combiners returning one of their arguments
const ofDimension =
  (combiner: Combiner.Combiner<Quantity>) => <D extends Exponents>(): Combiner.Combiner<Quantity<D>> =>
    combiner as unknown as Combiner.Combiner<Quantity<D>>

/**
 * A combiner keeping the largest of quantities of one dimension, whatever
 * their units.
 *
 * **When to use**
 *
 * Use to keep the largest quantity through APIs that consume a `Combiner`.
 * The dimension stays in the type, so the combiner only takes quantities of
 * that dimension; each call returns the same instance.
 *
 * **Example** (The longest leg of a trip)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, QuantitySI } from "effect"
 *
 * const { km, mi } = QuantitySI.units
 * const legs = [
 *   Quantity.make(BigDecimal.fromBigInt(12n), km),
 *   Quantity.make(BigDecimal.fromBigInt(8n), mi),
 *   Quantity.make(BigDecimal.fromBigInt(9n), km)
 * ] as const
 * const longest = Quantity.makeCombinerMax<{ readonly m: 1 }>().combine
 *
 * Quantity.format(legs.reduce(longest)) // => "8 m×1609.344"
 * ```
 *
 * @see {@link max} for comparing two quantities directly
 * @see {@link makeCombinerMin} for keeping the smallest
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const makeCombinerMax: <D extends Exponents>() => Combiner.Combiner<Quantity<D>> = /* @__PURE__ */ ofDimension(
  /* @__PURE__ */ Combiner.max(Order)
)

/**
 * A combiner keeping the smallest of quantities of one dimension, whatever
 * their units.
 *
 * **When to use**
 *
 * Use to keep the smallest quantity through APIs that consume a `Combiner`.
 * The dimension stays in the type; each call returns the same instance.
 *
 * @see {@link min} for comparing two quantities directly
 * @see {@link makeCombinerMax} for keeping the largest
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const makeCombinerMin: <D extends Exponents>() => Combiner.Combiner<Quantity<D>> = /* @__PURE__ */ ofDimension(
  /* @__PURE__ */ Combiner.min(Order)
)

const compareSame = (self: Quantity, that: Quantity): -1 | 0 | 1 => {
  if (self.unit !== that.unit) assertSameDimension(self.unit, that.unit)
  return compareValues(self as QuantityImpl, that as QuantityImpl)
}

type Compare = Binary<"boolean">

/**
 * Checks whether the first quantity is less than the second; both must have
 * the same dimension.
 *
 * **Gotchas**
 *
 * Quantities whose dimension is known only at runtime (typed with the wide
 * `Exponents`, as `decode` returns them) are refused at compile time: `refine`
 * them first. Only untyped code can pass two dimensions, a defect.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isLessThan: Compare = dual(2, (self: Quantity, that: Quantity) => compareSame(self, that) < 0)

/**
 * Checks whether the first quantity is less than or equal to the second;
 * both must have the same dimension.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isLessThanOrEqualTo: Compare = dual(2, (self: Quantity, that: Quantity) => compareSame(self, that) <= 0)

/**
 * Checks whether the first quantity is greater than the second; both must
 * have the same dimension.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isGreaterThan: Compare = dual(2, (self: Quantity, that: Quantity) => compareSame(self, that) > 0)

/**
 * Checks whether the first quantity is greater than or equal to the second;
 * both must have the same dimension.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isGreaterThanOrEqualTo: Compare = dual(
  2,
  (self: Quantity, that: Quantity) => compareSame(self, that) >= 0
)

/**
 * Returns the smaller of two quantities of the same dimension, the first
 * when they are equal.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const min: Binary<"quantity"> = dual(
  2,
  (self: Quantity, that: Quantity) => compareSame(self, that) <= 0 ? self : that
)

/**
 * Returns the larger of two quantities of the same dimension, the first when
 * they are equal.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const max: Binary<"quantity"> = dual(
  2,
  (self: Quantity, that: Quantity) => compareSame(self, that) >= 0 ? self : that
)

// Refuses an empty range rather than answering for it
/**
 * Restricts a quantity to an inclusive range of the same dimension.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const clamp: WithOptions<"range", "quantity"> = dual(
  2,
  (self: Quantity, options: { readonly minimum: Quantity; readonly maximum: Quantity }): Quantity => {
    // As `Order.clamp`: the minimum first, then the maximum, so a maximum below the minimum wins
    const atLeast = compareSame(self, options.minimum) < 0 ? options.minimum : self
    return compareSame(atLeast, options.maximum) > 0 ? options.maximum : atLeast
  }
)

/**
 * Checks whether a quantity lies in an inclusive range of the same
 * dimension.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const between: WithOptions<"range", "boolean"> = dual(
  2,
  (self: Quantity, options: { readonly minimum: Quantity; readonly maximum: Quantity }): boolean =>
    compareSame(self, options.minimum) >= 0 && compareSame(self, options.maximum) <= 0
)

/**
 * Checks whether two quantities of one dimension differ by at most a
 * tolerance of that dimension, exactly: for measurements, where equality is
 * too strict.
 *
 * **Details**
 *
 * The comparison is exact (`|self - that| <= |tolerance|`), in any units of
 * the dimension: `1 m` is within `1 mm` of `1000.5 mm`.
 *
 * **Example** (A tolerance of one millimetre)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const m = Dimension.make("m")
 * const metres = (amount: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), Quantity.makeUnit(m))
 * const millimetres = (amount: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), Quantity.makeUnit(m, -3))
 *
 * Quantity.equalsWithin(metres("1"), millimetres("1000.5"), millimetres("1")) // => true
 * Quantity.equalsWithin(metres("1"), millimetres("1002"), millimetres("1")) // => false
 * ```
 *
 * @see {@link equalsWithinRelative} for a tolerance relative to the values
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const equalsWithin: {
  <D extends Exponents>(that: Quantity<D>, tolerance: Quantity<D>): (self: Quantity<D> & SameAs<D, D>) => boolean
  <D extends Exponents>(self: Quantity<D> & SameAs<D, D>, that: Quantity<D>, tolerance: Quantity<D>): boolean
} = dual(3, (self: Quantity, that: Quantity, tolerance: Quantity): boolean => {
  const difference = abs(add(self as QuantityImpl, that as QuantityImpl, true))
  return compareSame(difference, abs(tolerance)) <= 0
})

/**
 * Checks whether two quantities of one dimension differ by at most a rate
 * of their mean magnitude, exactly: `1 %` accepts `100 m` and `101 m`.
 *
 * **Details**
 *
 * The comparison is exact: `2 × |self - that| <= |rate| × (|self| + |that|)`.
 * Two zeros are equal within any rate.
 *
 * **Example** (Within one percent)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const m = Quantity.makeUnit(Dimension.make("m"))
 * const metres = (amount: string) => Quantity.make(BigDecimal.fromStringUnsafe(amount), m)
 * const percent = (amount: string) =>
 *   Quantity.make(BigDecimal.fromStringUnsafe(amount), Quantity.makeUnit(Dimension.dimensionless, -2))
 *
 * Quantity.equalsWithinRelative(metres("100"), metres("101"), percent("1")) // => true
 * Quantity.equalsWithinRelative(metres("100"), metres("103"), percent("1")) // => false
 * ```
 *
 * @see {@link equalsWithin} for an absolute tolerance
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const equalsWithinRelative: {
  <D extends Exponents>(that: Quantity<D>, rate: Quantity<{}>): (self: Quantity<D> & SameAs<D, D>) => boolean
  <D extends Exponents>(self: Quantity<D> & SameAs<D, D>, that: Quantity<D>, rate: Quantity<{}>): boolean
} = dual(3, (self: Quantity, that: Quantity, rate: Quantity): boolean => {
  const a = self as QuantityImpl
  const difference = abs(add(a, that as QuantityImpl, true)) as QuantityImpl
  const twice = add(difference, difference, false)
  const magnitude = add(abs(self) as QuantityImpl, abs(that) as QuantityImpl, false) as QuantityImpl
  return compareSame(twice, multiply(magnitude, abs(rate)) as Quantity) <= 0
})

// `self` written in `unit` of its dimension, without trailing zeros; the conversion is known to be exact
const inUnit = (self: QuantityImpl, unit: Unit): Quantity => {
  // The register is read once the conversion has filled it
  const converted = convertDigits(self.digits, self.exponent, self.unit as UnitImpl, unit as UnitImpl)!
  const e = strip(convertedDigits, converted)
  return unchecked(unit, strippedDigits, e)
}

/**
 * Writes a quantity in its canonical form, the one equality and hashing
 * use: in the base unit of its dimension with no trailing zeros, when the
 * value has a finite decimal there; otherwise in the base unit divided by
 * the smallest integer that gives it one (`0.5 km/h` is `1.25` of
 * `m/s × 1/9`), so that nothing is rounded.
 *
 * **Example** (5 % of 1000 €)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Quantity.makeUnit(Dimension.make("EUR"))
 * const percent = Quantity.makeUnit(Dimension.dimensionless, -2)
 * const fee = Quantity.multiply(
 *   Quantity.make(BigDecimal.fromBigInt(1000n), EUR),
 *   Quantity.make(BigDecimal.fromBigInt(5n), percent)
 * )
 *
 * Quantity.format(fee) // => "5000 EUR×10^-2"
 * Quantity.format(Quantity.normalize(fee)) // => "50 EUR"
 * ```
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const normalize = <D extends Exponents>(self: Quantity<D>): Quantity<D> => {
  const impl = self as unknown as QuantityImpl
  if ((impl.unit as UnitImpl).decimal) {
    const e = strip(impl.digits, impl.exponent + impl.unit.scale)
    return unchecked(uncheckedUnit(self.unit.dimension, 0), strippedDigits, e)
  }
  const e = canonical(impl)
  const unit = factoredUnit(self.unit.dimension, 0, bigOne, canonicalDenominator)
  return unchecked(unit, strippedDigits, e)
}

/**
 * Writes a quantity with the prefix that reads best: among the vocabulary's
 * units that differ from its unit by a power of ten (`mm`, `m`, `km` for
 * metres; `€`, `k€` for euros), the largest in which the amount is at least
 * one, else the smallest. It never changes the system of units (`5280 ft`
 * stays in feet, `1609.344 m` becomes `1.609344 km`, not `1 mi`), so it is
 * always exact.
 *
 * **Details**
 *
 * The value is unchanged (the result is `Equal` to `self`). Without such a
 * unit in the vocabulary, returns the `normalize`d quantity.
 *
 * **Example** (Kilo-euros when they read better)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, Result } from "effect"
 *
 * const vocabulary = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 } })
 * const amount = Quantity.make(BigDecimal.fromBigInt(1500n), vocabulary.units["€"])
 *
 * Quantity.encode(Quantity.toCompact(amount, vocabulary), vocabulary) // => Result.succeed("1.5 k€")
 * ```
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const toCompact: {
  (encoder: Encoder): <D extends Exponents>(self: Quantity<D>) => Quantity<D>
  <D extends Exponents>(self: Quantity<D>, encoder: Encoder): Quantity<D>
} = dual(2, (self: QuantityImpl, vocabulary: Encoder): Quantity => {
  const unit = compactUnit(lexiconOf(vocabulary), self)
  return unit === undefined ? normalize(self) : inUnit(self, unit)
})

// The largest unit of the vocabulary in which the amount is at least one, else the smallest
// The largest of the quantity's prefixes in the vocabulary in which its amount is at least one, else the smallest
const compactUnit = (lexicon: Lexicon, self: QuantityImpl): Unit | undefined => {
  // Zero has no magnitude to fit: written in its base unit (`0 m`, not `0 nm`)
  if (signDigits(self.digits) === 0) return undefined
  const unit = self.unit as UnitImpl
  // A unit with no family in the vocabulary (`kWh/km`) is written in its base unit and read back in it: the compact
  // unit is chosen in the base unit's family (`N`, `kN`), as it will be once read back
  return compactIn(lexicon, self, unit.numerator, unit.denominator) ??
    (unit.numerator === BigInt(1) && unit.denominator === BigInt(1)
      ? undefined
      : compactIn(lexicon, self, BigInt(1), BigInt(1)))
}

// The compact unit of `self` among the vocabulary's units of factor `numerator / denominator × 10^k`
const compactIn = (lexicon: Lexicon, self: QuantityImpl, numerator: bigint, denominator: bigint): Unit | undefined => {
  const magnitude = unchecked(self.unit, absDigits(self.digits), self.exponent) as QuantityImpl
  let best: QuantityImpl | undefined
  let smallest: QuantityImpl | undefined
  for (const [, unit] of lexicon.names) {
    if (!Dimension.Equivalence(unit.dimension, self.unit.dimension)) continue
    const impl = unit as UnitImpl
    // Only one family's prefixes: units that differ by a power of ten, so compacting never changes the system of
    // units (metres stay metric, feet imperial) and is always exact
    if (impl.numerator !== numerator || impl.denominator !== denominator) continue
    // One of the unit, compared by value
    const one = unchecked(unit, 1, 0) as QuantityImpl
    if (smallest === undefined || compareValues(one, smallest) < 0) smallest = one
    if ((best === undefined || compareValues(one, best) > 0) && compareValues(magnitude, one) >= 0) best = one
  }
  // The base unit is of its own family, written in its dimension's normal form when no symbol names it (`m^3`)
  if (numerator === BigInt(1) && denominator === BigInt(1)) {
    const one = unchecked(uncheckedUnit(self.unit.dimension, 0), 1, 0) as QuantityImpl
    if (smallest === undefined || compareValues(one, smallest) < 0) smallest = one
    if ((best === undefined || compareValues(one, best) > 0) && compareValues(magnitude, one) >= 0) best = one
  }
  return (best ?? smallest)?.unit
}

/**
 * Totals quantities of any dimensions: one sum per dimension, in the unit the
 * dimension first appears in, in order of first appearance.
 *
 * **When to use**
 *
 * Use to total quantities of mixed dimensions, such as an invoice in several
 * currencies; `makeReducerSum` is for one dimension.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const sumByDimension = (quantities: Iterable<Quantity>): Array<Quantity> => {
  const totals: Array<Quantity> = []
  for (const q of quantities) {
    let i = 0
    while (i < totals.length && !Dimension.Equivalence(totals[i].unit.dimension, q.unit.dimension)) i++
    totals[i] = i === totals.length ? q : add(totals[i] as QuantityImpl, q as QuantityImpl, false)
  }
  return totals
}

// ---------------------------------------------------------------------------
// Writing quantities
// ---------------------------------------------------------------------------

// Writes `digits × 10^exponent` with the notation's separators
// Writes `digits × 10^exponent` with the notation's separators, building only the result
// Integer digits in the notation's groups: of three, or Indian (two, then the last three)
const groupDigits = (integer: string, notation: Notation): string => {
  const group = notation.group
  const size = integer.length
  if (group === "" || size <= 3) return integer
  let out: string
  if (notation.grouping === "indian") {
    const head = size - 3
    let end = head % 2 || 2
    out = integer.slice(0, end)
    for (; end < head; end += 2) out += group + integer.slice(end, end + 2)
    return out + group + integer.slice(head)
  }
  let end = size % 3 || 3
  out = integer.slice(0, end)
  for (; end < size; end += 3) out += group + integer.slice(end, end + 3)
  return out
}

// The whole part and the fraction's text of a safe-integer amount at a negative exponent (-15 at least), by exact
// integer arithmetic: registers, read once `splitAmount` has returned
let splitWhole = 0
let splitFraction = ""
const splitAmount = (digits: number, exponent: number): void => {
  const magnitude = digits < 0 ? -digits : digits
  const p = powersOfTen[-exponent]
  // The quotient rounded by the division is corrected: products of safe integers stay exact
  let whole = Math.trunc(magnitude / p)
  let fraction = magnitude - whole * p
  if (fraction < 0) {
    whole -= 1
    fraction += p
  } else if (fraction >= p) {
    whole += 1
    fraction -= p
  }
  splitWhole = whole
  splitFraction = fraction >= powersOfTen[-exponent - 1] ? `${fraction}` : `${fraction}`.padStart(-exponent, "0")
}

const writeAmount = (digits: Digits, exponent: number, notation: Notation): string => {
  if (typeof digits === "number" && exponent < 0 && exponent >= -15) {
    // Whole and fractional parts by exact integer arithmetic: only the whole part is sliced, into groups
    splitAmount(digits, exponent)
    const integer = groupDigits(`${splitWhole}`, notation)
    return digits < 0
      ? `-${integer}${notation.decimal}${splitFraction}`
      : `${integer}${notation.decimal}${splitFraction}`
  }
  // Zero rounded to tens or more is written once: `0`, not `00`
  if (exponent > 0 && signDigits(digits) === 0) return "0"
  // The text holds at least `|exponent|` digits, zeros or decimals: one past what the codec reads is refused before
  // any is written (`1e1073741824 m` would build a billion characters)
  if (Math.abs(exponent) >= notation.read.maximumLength) {
    throw new QuantityError({
      message: `the text is more than ${
        Math.abs(exponent)
      } characters long, more than the ${notation.read.maximumLength} the codec reads`
    })
  }
  const negative = digits < 0
  const text = String(negative ? -digits : digits)
  const length = text.length
  // Digits before the decimal point, taken from `text`, then zeros
  const whole = exponent >= 0 ? length : length + exponent
  const group = notation.group
  let out = negative ? "-" : ""
  if (whole <= 0) {
    out += "0"
  } else if (group === "" && exponent <= 0) {
    out += whole === length ? text : text.slice(0, whole)
  } else {
    // The integer digits, padded with the exponent's zeros, in chunks of three after the first
    const integer = exponent > 0 ? text + "0".repeat(exponent) : whole === length ? text : text.slice(0, whole)
    out += groupDigits(integer, notation)
  }
  if (exponent < 0) {
    out += notation.decimal
    for (let i = whole; i < 0; i++) out += "0"
    out += whole <= 0 ? text : text.slice(whole)
  }
  return out
}

/**
 * Formats a quantity for display as its amount and its unit separated by a
 * space; a dimensionless quantity as its plain value, so `12.5 %` is
 * `0.125`.
 *
 * @see {@link encode} for text that `decode` reads back
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const format = (self: Quantity): string => {
  // Digits as they are, with no BigDecimal built on the way
  const impl = self as QuantityImpl
  // A plain number has no unit to write: its value is written in the base unit, when it has a finite decimal
  const inOne = Dimension.isDimensionless(self.unit.dimension)
    ? convertDigits(impl.digits, impl.exponent, impl.unit as UnitImpl, one as UnitImpl)
    : undefined
  const dimensionless = inOne !== undefined
  const exponent = dimensionless ? strip(convertedDigits, inOne) : strip(impl.digits, impl.exponent)
  const amount = exponent > -16 && exponent < 16
    ? writeAmount(strippedDigits, exponent, plain)
    : BigDecimal.format(BigDecimal.make(toBigInt(strippedDigits), -exponent))
  return dimensionless ? amount : `${amount} ${formatUnit(self.unit)}`
}

const writeWith = (lexicon: Lexicon, self: Quantity): Result.Result<string, QuantityError> => {
  // A direct try: no closure or options object on the way
  try {
    const text = lexicon.notation.fractions ? settledText(lexicon, self) : writeQuantity(lexicon, self)
    // Never a text the codec's own reader refuses for its length
    const maximum = lexicon.notation.read.maximumLength
    return text.length > maximum
      ? Result.fail(
        new QuantityError({
          message: `the text is ${text.length} characters long, more than the ${maximum} the codec reads`
        })
      )
      : Result.succeed(text)
  } catch (error) {
    if (isQuantityError(error)) return Result.fail(error)
    if (Dimension.isDimensionError(error)) return Result.fail(new QuantityError({ message: error.message }))
    // An amount too large to write at all (`1e-1000000000 m` in its base unit)
    if (error instanceof RangeError) {
      return Result.fail(new QuantityError({ message: `too large to write: ${error.message}` }))
    }
    throw error
  }
}

// A fraction is read in its unit divided by its denominator (`1000/3 m` is 1000 of `m/3`), which the vocabulary may
// name (`1000 third`): the text written is the fixed point of writing what is read, reached from the first text
// written; reading keeps the value, so every step writes the same value
const settledText = (lexicon: Lexicon, self: Quantity): string => {
  let text = writeQuantity(lexicon, self)
  for (let step = 0; step < 3; step++) {
    const read = decode(text, lexicon as unknown as Decoder)
    if (Result.isFailure(read)) return text
    const again = writeQuantity(lexicon, read.success)
    if (again === text) return text
    text = again
  }
  return invalid(`${format(self)} has no text that reads back as written`)
}

const tokenOf = (lexicon: Lexicon, unit: Unit): string | undefined => {
  const names = lexicon.names
  for (let i = 0; i < names.length; i++) {
    if (UnitEquivalence(names[i][1], unit)) return names[i][0]
  }
  return undefined
}

// The unit the notation writes `self` in

const writeQuantity = (lexicon: Lexicon, self: Quantity): string =>
  (lexicon.writer ??= interpretedWriter(lexicon))(self as QuantityImpl)

const interpretedWriter = (lexicon: Lexicon): (self: QuantityImpl) => string =>
  lexicon.interpreted ??= makeWriter(lexicon)

// A unit's identity as a key: units equal by `UnitEquivalence` have equal keys
const unitKey = (unit: Unit): string =>
  `${dimensionKey(unit.dimension)}|${unit.scale}|${unit.numerator}/${unit.denominator}`

const powerExponents = [1, -1, 2, -2, 3, -3] as const

// The powers of the symbols of one dimension by unit, in the vocabulary's order
const powerIndex = (lexicon: Lexicon): Map<string, Array<readonly [string, number]>> => {
  if (lexicon.powers !== undefined) return lexicon.powers
  const index = new Map<string, Array<readonly [string, number]>>()
  for (const [symbol, unit] of lexicon.names) {
    if (pureName(unit) === undefined) continue
    for (const j of powerExponents) {
      const key = unitKey(raiseUnit(unit, j))
      const entries = index.get(key)
      if (entries === undefined) index.set(key, [[symbol, j]])
      else entries.push([symbol, j])
    }
  }
  return lexicon.powers = index
}

// The one dimension of a symbol of one dimension at a positive power (`km`, `h`, `L`, `ha`, `mol`), else undefined:
// composed units are written of these only, so that each dimension is named by one symbol (`km/h^2`, not `kV^3/J`)
const pureName = (unit: Unit): string | undefined => {
  let found: string | undefined = undefined
  for (const [name, exponent] of unit.dimension.exponents) {
    if (found !== undefined || exponent <= 0) return undefined
    found = name
  }
  return found
}

const power = (symbol: string, exponent: number): string => exponent === 1 ? symbol : `${symbol}^${exponent}`

// A unit written as a power of one symbol or a product or quotient of two (`km^2`, `km/h^2`, `mol/L`), symbols of one
// dimension each, two of different dimensions; a coherent unit keeps its normal form. Lookups in the symbols' powers:
// linear
const composedToken = (lexicon: Lexicon, unit: Unit): string | undefined => {
  const decimal = (unit as UnitImpl).decimal
  if (unit.scale === 0 && decimal) return undefined
  const names = new Set<string>()
  for (const [name] of unit.dimension.exponents) names.add(name)
  const index = powerIndex(lexicon)
  // A unit whose factor is a power of ten is always written exactly in its base unit: composed only as a positive
  // power (`km^2`) or of two symbols (`mol/L`), never a negative power (`mm^-2` for `km/L`)
  for (const [symbol, j] of index.get(unitKey(unit)) ?? []) {
    if (j !== 1 && (j > 0 || !decimal)) return power(symbol, j)
  }
  // Of the pairs, the plainest: smallest exponents, then coherent symbols (`mol/L`, not `mmol/cm^3`); the
  // vocabulary's order last
  let best: string | undefined = undefined
  let bestScore = Infinity
  for (const [first, a] of lexicon.names) {
    const name = pureName(a)
    if (name === undefined || !names.has(name)) continue
    for (let i = 1; i <= 3; i++) {
      const rest = index.get(unitKey(divideUnit(unit, raiseUnit(a, i))))
      if (rest === undefined) continue
      for (const [second, j] of rest) {
        const b = lexicon.tokens.get(second)!
        // the other dimension: two symbols of one say nothing one alone could not (`k€^2/€`, `J/N`)
        if (pureName(b) === name) continue
        const score = (i + Math.abs(j)) * 100 + (a.scale === 0 && (a as UnitImpl).decimal ? 0 : 1) +
          (b.scale === 0 && (b as UnitImpl).decimal ? 0 : 1)
        if (score < bestScore) {
          bestScore = score
          best = j < 0 ? `${power(first, i)}/${power(second, -j)}` : `${power(first, i)}·${power(second, j)}`
        }
      }
    }
  }
  return best
}

// The unit to write `unit` in and its token: its own, else a power, product or quotient of symbols, else the base
// unit's, else the dimension's normal form
const resolveUnit = (lexicon: Lexicon, unit: Unit): readonly [Unit, string | undefined] => {
  // Only what the codec's own reader takes: a unit within its power-of-ten bound, an amount alone if it reads one
  const maximum = Math.max(lexicon.notation.read.maximumExponent, lexicon.largestScale)
  if (Math.abs(unit.scale) <= maximum) {
    const token = tokenOf(lexicon, unit)
    if (token !== undefined) return [unit, token]
    const composed = composedToken(lexicon, unit)
    if (composed !== undefined) return [unit, composed]
  }
  const base = uncheckedUnit(unit.dimension, 0)
  const baseToken = tokenOf(lexicon, base)
  if (baseToken === undefined && Dimension.isDimensionless(base.dimension) && !lexicon.notation.read.unitless) {
    return invalid("the codec reads no amount without a unit, and the vocabulary has no symbol for one")
  }
  if (baseToken !== undefined || Dimension.isDimensionless(base.dimension)) return [base, baseToken]
  // The normal form reads back when each of its names is a token for that very base dimension, its exponents
  // within the reader's bound
  for (const [name, exponent] of base.dimension.exponents) {
    if (Math.abs(exponent) > maximumUnitExponent) {
      return invalid(`the unit ${formatUnit(unit)} has an exponent past what the codec reads`)
    }
    const named = lexicon.tokens.get(name)
    if (
      named === undefined || named.scale !== 0 || !(named as UnitImpl).decimal ||
      !Dimension.Equivalence(named.dimension, dimensionNamed(name))
    ) {
      return invalid(`the vocabulary cannot write the unit ${formatUnit(unit)}`)
    }
  }
  return [base, Dimension.format(base.dimension)]
}

// Digits without separators: the common case, with no grouping work at all
const plainAmount = (decimal: string) => (digits: Digits, exponent: number): string => {
  if (exponent === 0) return String(digits)
  if (typeof digits === "number" && exponent < 0 && exponent >= -15) {
    // Whole and fractional parts by exact integer arithmetic: no digit string to slice
    splitAmount(digits, exponent)
    return digits < 0 ? `-${splitWhole}${decimal}${splitFraction}` : `${splitWhole}${decimal}${splitFraction}`
  }
  const negative = digits < 0
  const text = String(negative ? -digits : digits)
  const sign = negative ? "-" : ""
  if (exponent > 0) return signDigits(digits) === 0 ? "0" : sign + text + "0".repeat(exponent)
  const whole = text.length + exponent
  return whole > 0
    ? sign + text.slice(0, whole) + decimal + text.slice(whole)
    : sign + "0" + decimal + "0".repeat(-whole) + text
}

// A symbol's unit, or a unit written of symbols (`km/h`), as the vocabulary reads it
const namedUnit = (lexicon: Lexicon, token: string): Unit | undefined => {
  const unit = lexicon.tokens.get(token)
  if (unit !== undefined) return unit
  const parsed = parseUnit(token, lexicon)
  return Result.isSuccess(parsed) ? parsed.success : undefined
}

// The unit a codec prefers for the dimension of `unit`, else `unit` itself
const preferredUnit = (lexicon: Lexicon, choice: { readonly [dimension: string]: string }, unit: Unit): Unit => {
  const key = dimensionKey(unit.dimension)
  // Own properties only: a dimension may be named like a prototype property
  // A symbol the codec does not read (a paired decoder may lack it): the unit as it is
  return Object.hasOwn(choice, key) ? namedUnit(lexicon, choice[key]) ?? unit : unit
}

// The symbol chosen for the unit's dimension, when the codec writes the unit with it
const chosenToken = (
  lexicon: Lexicon,
  choice: { readonly [dimension: string]: string },
  unit: Unit
): string | undefined => {
  const key = dimensionKey(unit.dimension)
  if (!Object.hasOwn(choice, key)) return undefined
  const token = choice[key]
  const named = namedUnit(lexicon, token)
  return named !== undefined && (named === unit || UnitEquivalence(named, unit)) ? token : undefined
}

// A writer assembled once per codec from the pieces its options need
const makeWriter = (lexicon: Lexicon): (self: QuantityImpl) => string => {
  const notation = lexicon.notation
  const digitsOf = notation.group === ""
    ? plainAmount(notation.decimal)
    : (digits: Digits, exponent: number) => writeAmount(digits, exponent, notation)
  const amountOf = (digits: Digits, exponent: number, precision: Precision | undefined): string => {
    if (precision === undefined) {
      // `strip` fills the register first; reading it in the same argument list would see the old value
      const e = strip(digits, exponent)
      return digitsOf(strippedDigits, e)
    }
    const scale = precision.scale
    const k = exponent + scale
    // Plain-number digits padded by a power of ten need no division
    const padded = typeof digits === "number" && k >= 0 && k < 16 ? digits * powersOfTen[k] : NaN
    const rounded = Number.isSafeInteger(padded) ? padded : divideShifted(digits, k, 1, precision.mode)
    const minimum = precision.minimum
    if (minimum === undefined || minimum >= scale) return digitsOf(rounded, -scale)
    // Trailing zeros dropped down to the minimum number of decimals
    const e = strip(rounded, -scale)
    return e > -minimum ? digitsOf(shift(strippedDigits, e + minimum), -minimum) : digitsOf(strippedDigits, e)
  }
  const choice = notation.unit
  const unitOf: (self: QuantityImpl) => Unit = choice === "as-is"
    ? (self) => self.unit
    : choice === "base"
    ? (self) => uncheckedUnit(self.unit.dimension, 0)
    : choice === "compact"
    ? (self) => compactUnit(lexicon, self) ?? uncheckedUnit(self.unit.dimension, 0)
    : (self) => preferredUnit(lexicon, choice, self.unit)
  // Per unit written: the unit, its token, and its dimension's precision, found once
  const resolved = new Map<Unit, readonly [Unit, string | undefined, Precision | undefined, string]>()
  const space = notation.space
  const before = notation.position === "before"
  const parentheses = notation.negative === "parentheses"
  // A unit before the amount, or negatives in parentheses: the sign moves out of the amount
  const layout = (amount: string, token: string | undefined): string => {
    const negative = amount.charCodeAt(0) === 45
    const magnitude = negative ? amount.slice(1) : amount
    // Its digits would run into the amount's
    if (before && space === "" && token !== undefined && isDigitCode(token.charCodeAt(token.length - 1))) {
      return invalid(`the unit ${token} ends with a digit: it cannot be written before the amount without a space`)
    }
    const text = token === undefined ? magnitude : before ? token + space + magnitude : magnitude + space + token
    return !negative ? text : parentheses ? "(" + text + ")" : "-" + text
  }
  const usual = !before && !parentheses
  return (self) => {
    let chosen = unitOf(self)
    // A compact unit is the compact unit of the amount written, rounded: `999.6 m` to no decimals is `1 km`, not
    // `1000 m`, which would be written `1 km` once read back; an amount rounded to zero goes to the base unit
    // A precision counts decimals of the unit written, so another unit rounds anew: chosen again until the unit
    // is the compact unit of its own rounded amount (6.05 mm to tens is 10 mm, then 0.605 cm to tens is 0 cm, then 0 m)
    const precision = choice === "compact" ? precisionFor(notation, chosen.dimension) : undefined
    if (precision !== undefined) {
      // At most two steps: a compact amount is at least one, and stays so rounded to a scale of zero or more
      for (let step = 0; step < 3; step++) {
        const rounded = unchecked(
          chosen,
          roundedIn(self, chosen as UnitImpl, precision.scale, precision.mode),
          -precision.scale
        )
        const again = signDigits((rounded as QuantityImpl).digits) === 0
          ? uncheckedUnit(chosen.dimension, 0)
          : compactUnit(lexicon, rounded as QuantityImpl) ?? uncheckedUnit(chosen.dimension, 0)
        if (UnitEquivalence(again, chosen)) break
        chosen = again
      }
    }
    let entry = resolved.get(chosen)
    if (entry === undefined) {
      const [unit, token] = resolveUnit(lexicon, chosen)
      // The symbol a codec chose for the dimension, rather than the first alias of its unit
      const named = typeof choice === "object" && unit === chosen ? chosenToken(lexicon, choice, unit) : undefined
      const written = named ?? token
      // What follows the amount, joined once: one concatenation per quantity written
      entry = [unit, written, precisionFor(notation, unit.dimension), written === undefined ? "" : space + written]
      if (resolved.size < parsedLimit) resolved.set(chosen, entry)
    }
    const target = entry[0] as UnitImpl
    const from = self.unit as UnitImpl
    let amount: string
    if (from.decimal && target.decimal) amount = amountOf(self.digits, exponentIn(self, target), entry[2])
    else {
      const e = convertDigits(self.digits, self.exponent, from, target)
      if (e !== undefined) amount = amountOf(convertedDigits, e, entry[2])
      else if (entry[2] !== undefined) {
        amount = amountOf(roundedIn(self, target, entry[2].scale, entry[2].mode), -entry[2].scale, entry[2])
      } else if (notation.fractions) {
        amount = fractionOf(self, target)
      } else {
        return invalid(
          `${format(self)} has no finite decimal in ${
            formatUnit(target)
          }: give a precision to round it, or write fractions`
        )
      }
    }
    if (!usual) return layout(amount, entry[1])
    return entry[1] === undefined ? amount : amount + entry[3]
  }
}

/**
 * Writes a quantity as text that `decode` reads back with the same
 * vocabulary, failing with `QuantityError` when the vocabulary cannot name
 * its unit.
 *
 * **Details**
 *
 * A unit that one of the vocabulary's symbols or dimension names stands for
 * is written with it, symbols first; else a power of one symbol or two
 * symbols of different dimensions (`km/h^2`, `k€/seat`), the plainest. Any
 * other unit is written in the base unit of its dimension, with the
 * dimension's normal form, which needs every base dimension declared. Only
 * text the codec's own reader takes is written.
 *
 * **Example** (Round-tripping through a vocabulary)
 *
 * ```ts import.meta.vitest
 * import { Quantity, Result } from "effect"
 *
 * const vocabulary = Quantity.vocabulary({ EUR: { "k€": 3 }, seat: {} })
 *
 * const price = Quantity.decodeUnsafe("1.5 k€/seat", vocabulary)
 *
 * Result.getOrThrow(Quantity.encode(price, vocabulary)) // => "1.5 k€/seat"
 * Result.getOrThrow(Quantity.encode(Quantity.decodeUnsafe("2 k€", vocabulary), vocabulary)) // => "2 k€"
 * ```
 *
 * @see {@link decode} for the inverse operation
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const encode: {
  <D extends string>(
    encoder: Encoder<D>
  ): <E extends Exponents>(self: Quantity<E> & Encodable<E, D>) => Result.Result<string, QuantityError>
  <E extends Exponents, D extends string>(
    self: Quantity<E>,
    encoder: Encoder<D> & Encodable<E, D>
  ): Result.Result<string, QuantityError>
} = dual(
  2,
  (self: Quantity, encoder: Encoder): Result.Result<string, QuantityError> => writeWith(lexiconOf(encoder), self)
)

// A quantity an encoder can write: built from its dimensions, or of dimensions known only at runtime
type Encodable<E, D extends string> = string extends keyof E ? unknown
  : [D] extends [never] ? unknown
  : [Exclude<keyof E, D>] extends [never] ? unknown
  : { readonly "dimensions the encoder does not write": Exclude<keyof E, D> }

// ---------------------------------------------------------------------------
// Compiling codec writers: the parts the compiler module reaches
// ---------------------------------------------------------------------------

// What compiled writers call: the parts that do not depend on the codec's options
const compilerRuntime = {
  powersOfTen,
  resolve: resolveUnit,
  base: (unit: Unit): Unit => uncheckedUnit(unit.dimension, 0),
  preferred: preferredUnit,
  chosenToken,
  divide: (x: number, y: number, mode: BigDecimal.RoundingMode): number => divideDigits(x, y, mode) as number,
  fallback: (lexicon: Lexicon, self: QuantityImpl): string => interpretedWriter(lexicon)(self)
}

/** @internal */
export type CompiledWriter = (runtime: typeof compilerRuntime, lexicon: Lexicon) => (self: QuantityImpl) => string

/**
 * What the compiler module needs of a codec: its notation, and where its writer goes.
 *
 * @internal
 */
export const compilerAccess = (codec: Encoder): {
  readonly notation: Notation
  readonly install: (writer: CompiledWriter) => void
} => {
  const lexicon = lexiconOf(codec)
  return {
    notation: lexicon.notation,
    install: (writer) => {
      lexicon.writer = writer(compilerRuntime, lexicon)
    }
  }
}
