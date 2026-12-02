/**
 * Exact decimal quantities with units, such as `12.5 k€`, `3 %`, or
 * `40 EUR/seat`.
 *
 * A `Unit` is a `Dimension` at a decimal scale: `k€` is `EUR` at `10^3`, `%`
 * is dimensionless at `10^-2`, and `bp` is dimensionless at `10^-4`. A
 * `Quantity` is a `BigDecimal` amount in a unit. Because scales are powers of
 * ten, conversions between units of one dimension are exact, and quantities
 * that denote the same value in different units (`1 k€` and `1000 €`) are
 * `Equal`.
 *
 * Units are read from text with an explicit vocabulary: declared base
 * dimension names and an optional table of symbols such as `k€` or `%`. There
 * are no implicit SI prefixes, and an unknown token is an error rather than a
 * new dimension.
 *
 * @stability unstable
 * @since 4.2.1
 */
import * as BigDecimal from "./BigDecimal.ts"
import * as Data from "./Data.ts"
import * as Dimension from "./Dimension.ts"
import * as Equal from "./Equal.ts"
import * as Equ from "./Equivalence.ts"
import { dual } from "./Function.ts"
import * as Hash from "./Hash.ts"
import { type Inspectable, NodeInspectSymbol } from "./Inspectable.ts"
import * as Option from "./Option.ts"
import { type Pipeable, pipeArguments } from "./Pipeable.ts"
import { hasProperty } from "./Predicate.ts"
import * as Result from "./Result.ts"

const TypeId = "~effect/Quantity"
const UnitTypeId = "~effect/Quantity/Unit"
const QuantityErrorTypeId = "~effect/Quantity/QuantityError"

/**
 * Represents a unit: a dimension at a decimal scale.
 *
 * **Details**
 *
 * An amount `a` in a unit of scale `s` denotes `a × 10^s` of the dimension's
 * base unit.
 *
 * @see {@link makeUnit} for creating units
 * @see {@link parseUnit} for reading units from text
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Unit extends Pipeable, Equal.Equal, Inspectable {
  readonly [UnitTypeId]: typeof UnitTypeId
  readonly dimension: Dimension.Dimension
  readonly scale: number
}

/**
 * Represents an exact decimal amount in a unit.
 *
 * **Details**
 *
 * Equality and hashing compare the denoted value, so `1 k€` and `1000 €` are
 * `Equal`. Use `amount` and `unit` to inspect how a quantity is written.
 *
 * @see {@link make} for creating quantities
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Quantity extends Pipeable, Equal.Equal, Inspectable {
  readonly [TypeId]: typeof TypeId
  readonly amount: BigDecimal.BigDecimal
  readonly unit: Unit
}

/**
 * Error raised for invalid units, symbol tables, or operations combining
 * quantities of different dimensions.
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

const checkScale = (scale: number): number =>
  Number.isSafeInteger(scale) ? scale : invalid(`scale must be a safe integer, received ${scale}`)

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

const UnitProto: Omit<Unit, "dimension" | "scale"> = {
  [UnitTypeId]: UnitTypeId,
  [Equal.symbol](this: Unit, that: unknown): boolean {
    return isUnit(that) && UnitEquivalence(this, that)
  },
  [Hash.symbol](this: Unit): number {
    return Hash.combine(Hash.hash(this.dimension), Hash.number(this.scale))
  },
  toString(this: Unit) {
    return `Unit(${formatUnit(this)})`
  },
  toJSON(this: Unit) {
    return { _id: "Unit", value: formatUnit(this) }
  },
  [NodeInspectSymbol](this: Unit) {
    return this.toJSON()
  },
  pipe() {
    return pipeArguments(this, arguments)
  }
}

const uncheckedUnit = (dimension: Dimension.Dimension, scale: number): Unit => {
  const self = Object.create(UnitProto)
  self.dimension = dimension
  self.scale = scale
  return self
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
 * Creates a unit from a dimension and a decimal scale, `0` by default, and
 * throws `QuantityError` when the scale is not a safe integer.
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
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const makeUnit = (dimension: Dimension.Dimension, scale: number = 0): Unit =>
  uncheckedUnit(dimension, checkScale(scale))

/**
 * The dimensionless unit at scale `0`, the unit of plain numbers.
 *
 * @stability unstable
 * @category constants
 * @since 4.2.1
 */
export const one: Unit = uncheckedUnit(Dimension.dimensionless, 0)

/**
 * Multiplies two units: dimensions multiply and scales add.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const multiplyUnit: {
  (that: Unit): (self: Unit) => Unit
  (self: Unit, that: Unit): Unit
} = dual(
  2,
  (self: Unit, that: Unit): Unit =>
    uncheckedUnit(Dimension.multiply(self.dimension, that.dimension), checkScale(self.scale + that.scale))
)

/**
 * Raises a unit to an integer power: the dimension's exponents and the scale
 * are multiplied.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const powUnit: {
  (n: number): (self: Unit) => Unit
  (self: Unit, n: number): Unit
} = dual(
  2,
  (self: Unit, n: number): Unit => uncheckedUnit(Dimension.pow(self.dimension, n), checkScale(n * self.scale) || 0) // `|| 0` turns -0 into 0
)

/**
 * Inverts a unit: the dimension is inverted and the scale negated.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const invertUnit = (self: Unit): Unit => powUnit(self, -1)

/**
 * Divides one unit by another.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divideUnit: {
  (that: Unit): (self: Unit) => Unit
  (self: Unit, that: Unit): Unit
} = dual(2, (self: Unit, that: Unit): Unit => multiplyUnit(self, invertUnit(that)))

/**
 * Provides structural equivalence for units: equal dimensions and scales.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const UnitEquivalence: Equ.Equivalence<Unit> = Equ.make((self, that) =>
  self.scale === that.scale && Dimension.Equivalence(self.dimension, that.dimension)
)

/**
 * Formats a unit as its dimension's normal form followed by `×10^scale` when
 * the scale is not `0`.
 *
 * **Details**
 *
 * The result is for display; `parseUnit` reads units through a declared
 * vocabulary instead.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const formatUnit = (self: Unit): string => {
  const dimension = Dimension.format(self.dimension)
  return self.scale === 0 ? dimension : `${dimension}×10^${self.scale}`
}

/**
 * The vocabulary `parseUnit` reads: declared base dimension names and
 * optional symbols that stand for units.
 *
 * @see {@link parseUnit} for the accepted syntax
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Vocabulary {
  readonly dimensions: Iterable<string>
  readonly symbols?: Readonly<Record<string, Unit>> | undefined
}

interface Lexicon {
  readonly symbols: ReadonlyMap<string, Unit>
}

const makeLexicon = (vocabulary: Vocabulary): Lexicon => {
  const symbols = new Map<string, Unit>()
  for (const name of vocabulary.dimensions) {
    if (!Dimension.isValidName(name)) invalid(`invalid dimension name ${JSON.stringify(name)}`)
    symbols.set(name, uncheckedUnit(Dimension.make(name), 0))
  }
  for (const [symbol, unit] of Object.entries(vocabulary.symbols ?? {})) {
    if (!Dimension.isValidName(symbol)) invalid(`invalid symbol ${JSON.stringify(symbol)}`)
    symbols.set(symbol, unit)
  }
  return { symbols }
}

const readToken = (lexicon: Lexicon, token: string): Unit => {
  const symbol = lexicon.symbols.get(token)
  if (symbol !== undefined) return symbol
  return invalid(`unknown unit ${JSON.stringify(token)}`)
}

// Trailing superscript digits are an exponent: `m²`, `m⁻¹`, `m¹⁰`
const readFactor = (lexicon: Lexicon, factor: string): Unit => {
  const parts = factor.split("^")
  if (parts.length === 2) return powUnit(readToken(lexicon, parts[0]), Dimension.parseExponent(parts[1]))
  if (parts.length > 2) return invalid(`invalid factor ${JSON.stringify(factor)}`)
  let start = factor.length
  let exponent = ""
  while (start > 0) {
    const digit = Dimension.superscripts.get(factor[start - 1])
    if (digit === undefined) break
    exponent = digit + exponent
    start--
  }
  if (start === factor.length) return readToken(lexicon, factor)
  return powUnit(readToken(lexicon, factor.slice(0, start)), Dimension.parseExponent(exponent))
}

const readProduct = (lexicon: Lexicon, input: string): Unit =>
  input.split("·").reduce((acc, factor) => multiplyUnit(acc, readFactor(lexicon, factor)), one)

const parseUnitOrThrow = (lexicon: Lexicon, input: string): Unit => {
  const parts = input.replaceAll("*", "·").split("/")
  switch (parts.length) {
    case 1:
      return readProduct(lexicon, parts[0])
    case 2: {
      const [numerator, denominator] = parts
      if (denominator.includes("·")) {
        return invalid("a denominator is a single factor; write `a·b^-1·c^-1` instead of `a/b·c`")
      }
      const n = numerator === "1" ? one : readProduct(lexicon, numerator)
      return divideUnit(n, readFactor(lexicon, denominator))
    }
    default:
      return invalid("at most one `/` is allowed")
  }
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
 * Symbol and dimension names must satisfy `Dimension.isValidName`.
 *
 * **Example** (Reading finance jargon)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Quantity, Result } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const vocabulary: Quantity.Vocabulary = {
 *   dimensions: ["seat"],
 *   symbols: {
 *     "€": Quantity.makeUnit(EUR),
 *     "k€": Quantity.makeUnit(EUR, 3),
 *     "%": Quantity.makeUnit(Dimension.dimensionless, -2)
 *   }
 * }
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
  (vocabulary: Vocabulary): (input: string) => Result.Result<Unit, QuantityError>
  (input: string, vocabulary: Vocabulary): Result.Result<Unit, QuantityError>
} = function() {
  if (arguments.length >= 2) return parseWith(attempt(() => makeLexicon(arguments[1])), arguments[0])
  const lexicon = attempt(() => makeLexicon(arguments[0]))
  return (input: string) => parseWith(lexicon, input)
} as any

const parseWith = (
  lexicon: Result.Result<Lexicon, QuantityError>,
  input: string
): Result.Result<Unit, QuantityError> =>
  Result.mapError(
    Result.flatMap(lexicon, (lexicon) => attempt(() => parseUnitOrThrow(lexicon, input))),
    (error) => new QuantityError({ message: `Invalid Unit ${JSON.stringify(input)}: ${error.message}`, input })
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
  (vocabulary: Vocabulary): (input: string) => Unit
  (input: string, vocabulary: Vocabulary): Unit
} = function() {
  if (arguments.length >= 2) return Result.getOrThrow(parseUnit(arguments[0], arguments[1]))
  const parse = parseUnit(arguments[0])
  return (input: string) => Result.getOrThrow(parse(input))
} as any

// ---------------------------------------------------------------------------
// Quantities
// ---------------------------------------------------------------------------

// The amount expressed in a unit of the same dimension; exact since scales are powers of ten
const rescale = (self: Quantity, unit: Unit): BigDecimal.BigDecimal =>
  BigDecimal.make(self.amount.value, self.amount.scale - self.unit.scale + unit.scale)

const baseAmount = (self: Quantity): BigDecimal.BigDecimal => rescale(self, one)

const QuantityProto: Omit<Quantity, "amount" | "unit"> = {
  [TypeId]: TypeId,
  [Equal.symbol](this: Quantity, that: unknown): boolean {
    return isQuantity(that) && Equivalence(this, that)
  },
  [Hash.symbol](this: Quantity): number {
    return Hash.combine(Hash.hash(this.unit.dimension), Hash.hash(baseAmount(this)))
  },
  toString(this: Quantity) {
    return `Quantity(${format(this)})`
  },
  toJSON(this: Quantity) {
    return { _id: "Quantity", amount: BigDecimal.format(this.amount), unit: formatUnit(this.unit) }
  },
  [NodeInspectSymbol](this: Quantity) {
    return this.toJSON()
  },
  pipe() {
    return pipeArguments(this, arguments)
  }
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
  (unit: Unit): (amount: BigDecimal.BigDecimal) => Quantity
  (amount: BigDecimal.BigDecimal, unit: Unit): Quantity
} = dual(2, (amount: BigDecimal.BigDecimal, unit: Unit): Quantity => {
  const self = Object.create(QuantityProto)
  self.amount = amount
  self.unit = unit
  return self
})

const mismatch = (self: Unit, that: Unit): QuantityError =>
  new QuantityError({
    message: `dimension mismatch: ${Dimension.format(self.dimension)} and ${Dimension.format(that.dimension)}`
  })

/**
 * Expresses a quantity in another unit of the same dimension, failing with
 * `QuantityError` when the dimensions differ.
 *
 * **Details**
 *
 * The conversion is exact: units of one dimension differ by a power of ten.
 *
 * **Example** (Converting kilo-euros to euros)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity, Result } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("1.25"), Quantity.makeUnit(EUR, 3))
 * const euros = Result.getOrThrow(Quantity.convert(price, Quantity.makeUnit(EUR)))
 *
 * BigDecimal.format(euros.amount) // => "1250"
 * ```
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const convert: {
  (unit: Unit): (self: Quantity) => Result.Result<Quantity, QuantityError>
  (self: Quantity, unit: Unit): Result.Result<Quantity, QuantityError>
} = dual(2, (self: Quantity, unit: Unit): Result.Result<Quantity, QuantityError> => {
  if (!Dimension.Equivalence(self.unit.dimension, unit.dimension)) return Result.fail(mismatch(self.unit, unit))
  return Result.succeed(
    make(rescale(self, unit), unit)
  )
})

// `that`'s amount in `self`'s unit, when the dimensions agree
const align = (self: Quantity, that: Quantity): Result.Result<BigDecimal.BigDecimal, QuantityError> =>
  Dimension.Equivalence(self.unit.dimension, that.unit.dimension)
    ? Result.succeed(rescale(that, self.unit))
    : Result.fail(mismatch(self.unit, that.unit))

/**
 * Adds two quantities of the same dimension, in the unit of the first,
 * failing with `QuantityError` when the dimensions differ.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const sum: {
  (that: Quantity): (self: Quantity) => Result.Result<Quantity, QuantityError>
  (self: Quantity, that: Quantity): Result.Result<Quantity, QuantityError>
} = dual(
  2,
  (self: Quantity, that: Quantity): Result.Result<Quantity, QuantityError> =>
    Result.map(align(self, that), (amount) => make(BigDecimal.sum(self.amount, amount), self.unit))
)

/**
 * Subtracts a quantity from another of the same dimension, in the unit of
 * the first, failing with `QuantityError` when the dimensions differ.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const subtract: {
  (that: Quantity): (self: Quantity) => Result.Result<Quantity, QuantityError>
  (self: Quantity, that: Quantity): Result.Result<Quantity, QuantityError>
} = dual(
  2,
  (self: Quantity, that: Quantity): Result.Result<Quantity, QuantityError> =>
    Result.map(align(self, that), (amount) => make(BigDecimal.subtract(self.amount, amount), self.unit))
)

/**
 * Multiplies two quantities: amounts and units multiply.
 *
 * **Example** (A price per seat times seats)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const vocabulary = { dimensions: ["EUR", "seat"] }
 * const price = Quantity.make(BigDecimal.fromBigInt(40n), Quantity.parseUnitUnsafe("EUR/seat", vocabulary))
 * const seats = Quantity.make(BigDecimal.fromBigInt(12n), Quantity.parseUnitUnsafe("seat", vocabulary))
 *
 * Quantity.format(Quantity.multiply(price, seats)) // => "480 EUR"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const multiply: {
  (that: Quantity): (self: Quantity) => Quantity
  (self: Quantity, that: Quantity): Quantity
} = dual(
  2,
  (self: Quantity, that: Quantity): Quantity =>
    make(BigDecimal.multiply(self.amount, that.amount), multiplyUnit(self.unit, that.unit))
)

/**
 * Divides two quantities: amounts and units divide. Returns `None` when the
 * divisor's amount is zero.
 *
 * @see {@link BigDecimal.divide} for the precision of the amount
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divide: {
  (that: Quantity): (self: Quantity) => Option.Option<Quantity>
  (self: Quantity, that: Quantity): Option.Option<Quantity>
} = dual(
  2,
  (self: Quantity, that: Quantity): Option.Option<Quantity> =>
    Option.map(
      BigDecimal.divide(self.amount, that.amount),
      (amount) => make(amount, divideUnit(self.unit, that.unit))
    )
)

/**
 * Negates the amount of a quantity.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const negate = (self: Quantity): Quantity => make(BigDecimal.negate(self.amount), self.unit)

/**
 * Provides equivalence by denoted value: same dimension and equal amounts
 * once expressed in one unit.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Equivalence: Equ.Equivalence<Quantity> = Equ.make((self, that) =>
  Dimension.Equivalence(self.unit.dimension, that.unit.dimension) &&
  BigDecimal.Equivalence(baseAmount(self), baseAmount(that))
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
 * Formats a quantity as its amount and its unit separated by a space.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const format = (self: Quantity): string => `${BigDecimal.format(self.amount)} ${formatUnit(self.unit)}`
