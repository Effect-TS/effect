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
 * Units and quantities carry their dimension's exponents as a type parameter,
 * so adding euros to metres, or converting euros to seats, is a compile-time
 * error, and products compute their dimension. Values read from text or
 * decoded by a schema have a dimension known only at runtime; `refine`
 * checks it and restores the type.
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
import * as internal from "./internal/dimension.ts"
import * as Option from "./Option.ts"
import * as order from "./Order.ts"
import { type Pipeable, pipeArguments } from "./Pipeable.ts"
import { hasProperty } from "./Predicate.ts"
import * as Reducer from "./Reducer.ts"
import * as Result from "./Result.ts"
import type * as Types from "./Types.ts"

const TypeId = "~effect/Quantity"
const UnitTypeId = "~effect/Quantity/Unit"
const QuantityErrorTypeId = "~effect/Quantity/QuantityError"

type Exponents = Dimension.Exponents
type SameAs<A extends Exponents, B extends Exponents> = Dimension.SameAs<A, B>

/**
 * Represents a unit: a dimension at a decimal scale.
 *
 * **Details**
 *
 * An amount `a` in a unit of scale `s` denotes `a × 10^s` of the dimension's
 * base unit. The type parameter is the dimension's exponents.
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
  readonly scale: number
}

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

const checkScale = (scale: number): number =>
  Number.isSafeInteger(scale) ? scale : invalid(`scale must be a safe integer, received ${scale}`)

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
interface UnitImpl extends Unit<any> {}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
class UnitImpl {
  readonly dimension: Dimension.Dimension
  readonly scale: number
  readonly hash: number
  inverse: UnitImpl | undefined = undefined
  products: Map<UnitImpl, UnitImpl> | undefined = undefined
  constructor(dimension: Dimension.Dimension, scale: number) {
    this.dimension = dimension
    this.scale = scale
    this.hash = Hash.combine(Hash.hash(dimension), Hash.number(scale))
  }
}

const UnitProto: Omit<Unit, "dimension" | "scale"> = {
  [UnitTypeId]: variance,
  [Equal.symbol](this: Unit, that: unknown): boolean {
    return isUnit(that) && UnitEquivalence(this, that)
  },
  [Hash.symbol](this: UnitImpl): number {
    return this.hash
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

for (const key of Reflect.ownKeys(UnitProto)) {
  Object.defineProperty(UnitImpl.prototype, key, Object.getOwnPropertyDescriptor(UnitProto, key)!)
}

const uncheckedUnit = <D extends Exponents>(dimension: Dimension.Dimension<D>, scale: number): Unit<D> => {
  const slot = dimension as unknown as { [internal.unitsSlot]: Map<number, UnitImpl> | undefined }
  let units = slot[internal.unitsSlot]
  const cached = units?.get(scale)
  if (cached !== undefined) return cached as any
  const self = new UnitImpl(dimension, scale)
  if (units === undefined) units = slot[internal.unitsSlot] = new Map()
  if (units.size < unitLimit) units.set(scale, self)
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
export const makeUnit = <D extends Exponents>(dimension: Dimension.Dimension<D>, scale: number = 0): Unit<D> =>
  uncheckedUnit(dimension, checkScale(scale))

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
  const product = uncheckedUnit(
    Dimension.multiply(self.dimension, that.dimension),
    checkScale(self.scale + that.scale)
  ) as UnitImpl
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
  <const N extends number>(n: N): <A extends Exponents>(self: Unit<A>) => Unit<Dimension.Pow<A, N>>
  <A extends Exponents, const N extends number>(self: Unit<A>, n: N): Unit<Dimension.Pow<A, N>>
} = dual(
  2,
  // `|| 0` turns -0 into 0
  (self: Unit, n: number): Unit => uncheckedUnit(Dimension.pow(self.dimension, n), checkScale(n * self.scale) || 0)
)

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
    const inverse = uncheckedUnit(Dimension.invert(impl.dimension), -impl.scale || 0) as UnitImpl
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
  self.scale === that.scale &&
  (self.dimension === that.dimension || Dimension.Equivalence(self.dimension, that.dimension))
)

/**
 * Formats a unit as its dimension's normal form followed by `×10^scale` when
 * the scale is not `0`.
 *
 * **Details**
 *
 * The result is for display; `formatWith` writes text that `parse` reads
 * back through a vocabulary.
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
 * The vocabulary that units are read and written with: declared base
 * dimension names and optional symbols that stand for units.
 *
 * **Gotchas**
 *
 * A vocabulary is validated once and cached by identity, so treat it as
 * immutable after its first use.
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
  // Tokens to units: declared dimension names, then symbols, which take precedence
  readonly tokens: ReadonlyMap<string, Unit>
  // Units to tokens for writing, symbols first
  readonly names: ReadonlyArray<readonly [string, Unit]>
  // Parse results by input, bounded: units and quantities are immutable, so they are shared
  readonly units: Map<string, Result.Result<Unit, QuantityError>>
  readonly quantities: Map<string, Result.Result<Quantity, QuantityError>>
}

const parsedLimit = 1024
const unitsCache = (lexicon: Lexicon) => lexicon.units
const quantitiesCache = (lexicon: Lexicon) => lexicon.quantities

const lexicons = new WeakMap<Vocabulary, Result.Result<Lexicon, QuantityError>>()

const makeLexicon = (vocabulary: Vocabulary): Lexicon => {
  const tokens = new Map<string, Unit>()
  const names: Array<readonly [string, Unit]> = []
  for (const [symbol, unit] of Object.entries(vocabulary.symbols ?? {})) {
    if (!Dimension.isValidName(symbol)) invalid(`invalid symbol ${JSON.stringify(symbol)}`)
    names.push([symbol, unit])
  }
  for (const name of vocabulary.dimensions) {
    if (!Dimension.isValidName(name)) invalid(`invalid dimension name ${JSON.stringify(name)}`)
    const unit = uncheckedUnit(Dimension.make(name), 0)
    tokens.set(name, unit)
    names.push([name, unit])
  }
  for (const [symbol, unit] of Object.entries(vocabulary.symbols ?? {})) tokens.set(symbol, unit)
  return { tokens, names, units: new Map(), quantities: new Map() }
}

const getLexicon = (vocabulary: Vocabulary): Result.Result<Lexicon, QuantityError> => {
  let lexicon = lexicons.get(vocabulary)
  if (lexicon === undefined) {
    lexicon = attempt(() => makeLexicon(vocabulary))
    lexicons.set(vocabulary, lexicon)
  }
  return lexicon
}

const readToken = (lexicon: Lexicon, token: string): Unit =>
  lexicon.tokens.get(token) ?? invalid(`unknown unit ${JSON.stringify(token)}`)

const readExponent = (input: string): number =>
  internal.readExponent(input) ?? invalid(`invalid exponent ${JSON.stringify(input)}`)

// Trailing superscript digits are an exponent: `m²`, `m⁻¹`, `m¹⁰`
const readFactor = (lexicon: Lexicon, factor: string): Unit => {
  const parts = factor.split("^")
  if (parts.length === 2) return powUnit(readToken(lexicon, parts[0]), readExponent(parts[1]))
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
  return powUnit(readToken(lexicon, factor.slice(0, start)), readExponent(exponent))
}

const readProduct = (lexicon: Lexicon, input: string): Unit =>
  input.split("·").reduce((acc: Unit, factor) => multiplyUnit(acc, readFactor(lexicon, factor)), one)

const readUnit = (lexicon: Lexicon, input: string): Unit => {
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

// Fast path: a cached result, with no allocation
const withLexicon = <A>(
  label: string,
  input: string,
  vocabulary: Vocabulary,
  cache: (lexicon: Lexicon) => Map<string, Result.Result<A, QuantityError>>,
  read: (lexicon: Lexicon, input: string) => A
): Result.Result<A, QuantityError> => {
  const lexicon = lexicons.get(vocabulary)
  if (lexicon !== undefined && lexicon._tag === "Success") {
    const cached = cache(lexicon.success).get(input)
    if (cached !== undefined) return cached
  }
  return readAndCache(label, input, vocabulary, cache, read)
}

const readAndCache = <A>(
  label: string,
  input: string,
  vocabulary: Vocabulary,
  cache: (lexicon: Lexicon) => Map<string, Result.Result<A, QuantityError>>,
  read: (lexicon: Lexicon, input: string) => A
): Result.Result<A, QuantityError> => {
  const lexicon = getLexicon(vocabulary)
  const result = Result.mapError(
    Result.flatMap(lexicon, (lexicon) => attempt(() => read(lexicon, input))),
    (error) => new QuantityError({ message: `Invalid ${label} ${JSON.stringify(input)}: ${error.message}`, input })
  )
  if (Result.isSuccess(lexicon)) {
    const parsed = cache(lexicon.success)
    if (parsed.size < parsedLimit) parsed.set(input, result)
  }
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
} = dual(
  2,
  (input: string, vocabulary: Vocabulary): Result.Result<Unit, QuantityError> =>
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
  (vocabulary: Vocabulary): (input: string) => Unit
  (input: string, vocabulary: Vocabulary): Unit
} = dual(2, (input: string, vocabulary: Vocabulary): Unit => Result.getOrThrow(parseUnit(input, vocabulary)))

// ---------------------------------------------------------------------------
// Quantities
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
const shift = (d: Digits, k: number): Digits => {
  if (k === 0) return d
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

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
interface QuantityImpl extends Quantity<any> {}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
class QuantityImpl {
  readonly unit: Unit
  readonly digits: Digits
  readonly exponent: number
  constructor(unit: Unit, digits: Digits, exponent: number) {
    this.unit = unit
    this.digits = digits
    this.exponent = exponent
  }
  get amount(): BigDecimal.BigDecimal {
    return BigDecimal.make(toBigInt(this.digits), -this.exponent || 0)
  }
}

const unchecked = <D extends Exponents>(unit: Unit<D>, digits: Digits, exponent: number): Quantity<D> =>
  new QuantityImpl(unit, digits, exponent) as any

// Compares `self` with `that`, both read at their exponents in units of one dimension
const compareAt = (xd: Digits, xe: number, yd: Digits, ye: number): -1 | 0 | 1 => {
  const e = Math.min(xe, ye)
  return compareDigits(shift(xd, xe - e), shift(yd, ye - e))
}

// The exponent of `that`'s digits once expressed in `unit`
const exponentIn = (self: QuantityImpl, unit: Unit): number => self.exponent + self.unit.scale - unit.scale

const QuantityProto: Omit<Quantity, "amount" | "unit"> = {
  [TypeId]: variance,
  [Equal.symbol](this: Quantity, that: unknown): boolean {
    return isQuantity(that) && Equivalence(this, that)
  },
  [Hash.symbol](this: QuantityImpl): number {
    return hash(this)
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

for (const key of Reflect.ownKeys(QuantityProto)) {
  Object.defineProperty(QuantityImpl.prototype, key, Object.getOwnPropertyDescriptor(QuantityProto, key)!)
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
 * const Price = Schema.QuantityFromString({ dimensions: ["EUR", "m"] }).pipe(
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
 * const parsed = Quantity.parseUnsafe("12.5 EUR", { dimensions: ["EUR", "m"] })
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
 * Expresses a quantity in another unit of the same dimension.
 *
 * **Details**
 *
 * The conversion is exact: units of one dimension differ by a power of ten.
 * A unit of another dimension is a compile-time error.
 *
 * **Gotchas**
 *
 * Throws `QuantityError` when the dimensions differ at runtime, which only
 * values typed with the wide `Exponents` can reach; `refine` them first.
 *
 * **Example** (Converting kilo-euros to euros)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const price = Quantity.make(BigDecimal.fromStringUnsafe("1.25"), Quantity.makeUnit(EUR, 3))
 *
 * BigDecimal.format(Quantity.convert(price, Quantity.makeUnit(EUR)).amount) // => "1250"
 * ```
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const convert: {
  <B extends Exponents>(unit: Unit<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, unit: Unit<B> & SameAs<A, B>): Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, unit: Unit<B>): Quantity<A>
} = dual(2, (self: Quantity, unit: Unit): Quantity => {
  assertSameDimension(self.unit, unit)
  return unchecked(unit, (self as QuantityImpl).digits, exponentIn(self as QuantityImpl, unit))
})

// `self + sign × that`, in `self`'s unit
const add = (self: QuantityImpl, that: QuantityImpl, negate: boolean): Quantity => {
  const unit = self.unit
  if (unit !== that.unit) assertSameDimension(unit, that.unit)
  const xe = self.exponent
  const ye = exponentIn(that, unit)
  const e = Math.min(xe, ye)
  const y = shift(that.digits, ye - e)
  return unchecked(unit, addDigits(shift(self.digits, xe - e), negate ? negateDigits(y) : y), e)
}

/**
 * Adds two quantities of the same dimension, in the unit of the first.
 *
 * **Gotchas**
 *
 * Throws `QuantityError` when the dimensions differ at runtime, which only
 * values typed with the wide `Exponents` can reach; `refine` them first.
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
export const sum: {
  <B extends Exponents>(that: Quantity<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B> & SameAs<A, B>): Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, that: Quantity<B>): Quantity<A>
} = dual(
  2,
  (self: Quantity, that: Quantity): Quantity => add(self as QuantityImpl, that as QuantityImpl, false)
)

/**
 * Subtracts a quantity from another of the same dimension, in the unit of
 * the first.
 *
 * **Gotchas**
 *
 * Throws `QuantityError` when the dimensions differ at runtime, which only
 * values typed with the wide `Exponents` can reach; `refine` them first.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const subtract: {
  <B extends Exponents>(that: Quantity<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B> & SameAs<A, B>): Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, that: Quantity<B>): Quantity<A>
} = dual(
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
 * Divides two quantities: amounts and units divide. Returns `None` when the
 * divisor's amount is zero.
 *
 * @see {@link BigDecimal.divide} for the precision of the amount
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divide: {
  <B extends Exponents>(
    that: Quantity<B>
  ): <A extends Exponents>(self: Quantity<A>) => Option.Option<Quantity<Dimension.Divide<A, B>>>
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    that: Quantity<B>
  ): Option.Option<Quantity<Dimension.Divide<A, B>>>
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
export const negate = <D extends Exponents>(self: Quantity<D>): Quantity<D> =>
  unchecked(
    self.unit,
    negateDigits((self as unknown as QuantityImpl).digits),
    (self as unknown as QuantityImpl).exponent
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
 * Combining a value of another dimension throws `QuantityError`, which only
 * values typed with the wide `Exponents` can reach.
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
      const values = Array.isArray(collection) ? collection : Array.from(collection)
      // Fast path: plain-number digits, aligned by powers of ten while they stay safe integers
      let digits: Digits = 0
      let exponent = 0
      let i = 0
      if (values.length > 0) {
        const first = values[0] as unknown as QuantityImpl
        if (first.unit !== unit) assertSameDimension(unit, first.unit)
        exponent = exponentIn(first, unit)
        let acc = 0
        for (; i < values.length; i++) {
          const q = values[i] as unknown as QuantityImpl
          let d = q.digits
          if (typeof d !== "number") break
          let e: number
          if (q.unit === unit) e = q.exponent
          else if (q.unit.dimension === unit.dimension) e = q.exponent + q.unit.scale - unit.scale
          else break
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
        const q = values[i] as unknown as QuantityImpl
        if (q.unit !== unit) assertSameDimension(unit, q.unit)
        const e = exponentIn(q, unit)
        const min = Math.min(exponent, e)
        digits = addDigits(shift(digits, exponent - min), shift(q.digits, e - min))
        exponent = min
      }
      return unchecked(unit, digits, exponent)
    }
  )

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
  // Hash the value in the base unit, with trailing zeros removed, so equal values hash equally
  let d = (self as QuantityImpl).digits
  let e = (self as QuantityImpl).exponent + (self as QuantityImpl).unit.scale
  if (typeof d === "bigint") {
    while (d !== BigInt(0) && d % BigInt(10) === BigInt(0)) {
      d = d / BigInt(10)
      e++
    }
    d = demote(d)
  }
  if (typeof d === "number") {
    while (d !== 0 && d % 10 === 0) {
      d = d / 10
      e++
    }
  }
  if (d === 0) e = 0
  const h = typeof d === "number" ? Hash.number(d) : Hash.string(d.toString())
  // An interned dimension carries its hash: no trip through `Hash.hash` and its cache
  return Hash.combine(
    ((self as QuantityImpl).unit.dimension as unknown as { readonly hash: number }).hash,
    Hash.combine(h, e)
  )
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
  Dimension.Equivalence(self.unit.dimension, that.unit.dimension) &&
  compareAt(
      (self as QuantityImpl).digits,
      (self as QuantityImpl).exponent + self.unit.scale,
      (that as QuantityImpl).digits,
      (that as QuantityImpl).exponent + that.unit.scale
    ) === 0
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
  Dimension.Order(self.unit.dimension, that.unit.dimension) ||
  compareAt(
    (self as QuantityImpl).digits,
    (self as QuantityImpl).exponent + self.unit.scale,
    (that as QuantityImpl).digits,
    (that as QuantityImpl).exponent + that.unit.scale
  )
)

const compareSame = (self: Quantity, that: Quantity): -1 | 0 | 1 => {
  if (self.unit !== that.unit) assertSameDimension(self.unit, that.unit)
  return compareAt(
    (self as QuantityImpl).digits,
    (self as QuantityImpl).exponent + self.unit.scale,
    (that as QuantityImpl).digits,
    (that as QuantityImpl).exponent + that.unit.scale
  )
}

type Compare = {
  <B extends Exponents>(that: Quantity<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => boolean
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B> & SameAs<A, B>): boolean
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, that: Quantity<B>): boolean
}

/**
 * Checks whether the first quantity is less than the second; both must have
 * the same dimension.
 *
 * **Gotchas**
 *
 * Throws `QuantityError` when the dimensions differ at runtime, which only
 * values typed with the wide `Exponents` can reach; `refine` them first.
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
export const min: {
  <B extends Exponents>(that: Quantity<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B> & SameAs<A, B>): Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, that: Quantity<B>): Quantity<A>
} = dual(2, (self: Quantity, that: Quantity) => compareSame(self, that) <= 0 ? self : that)

/**
 * Returns the larger of two quantities of the same dimension, the first when
 * they are equal.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const max: {
  <B extends Exponents>(that: Quantity<B>): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A>, that: Quantity<B> & SameAs<A, B>): Quantity<A>
  <A extends Exponents, B extends Exponents>(self: Quantity<A> & SameAs<B, A>, that: Quantity<B>): Quantity<A>
} = dual(2, (self: Quantity, that: Quantity) => compareSame(self, that) >= 0 ? self : that)

/**
 * Restricts a quantity to an inclusive range of the same dimension.
 *
 * @see {@link isLessThan} for the runtime check of dimensions
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const clamp: {
  <B extends Exponents>(
    options: { readonly minimum: Quantity<B>; readonly maximum: Quantity<B> }
  ): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => Quantity<A>
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    options: { readonly minimum: Quantity<B> & SameAs<A, B>; readonly maximum: Quantity<B> & SameAs<A, B> }
  ): Quantity<A>
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A> & SameAs<B, A>,
    options: { readonly minimum: Quantity<B>; readonly maximum: Quantity<B> }
  ): Quantity<A>
} = dual(
  2,
  (self: Quantity, options: { readonly minimum: Quantity; readonly maximum: Quantity }): Quantity =>
    compareSame(self, options.minimum) < 0
      ? options.minimum
      : compareSame(self, options.maximum) > 0
      ? options.maximum
      : self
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
export const between: {
  <B extends Exponents>(
    options: { readonly minimum: Quantity<B>; readonly maximum: Quantity<B> }
  ): <A extends Exponents>(self: Quantity<A> & SameAs<B, A>) => boolean
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A>,
    options: { readonly minimum: Quantity<B> & SameAs<A, B>; readonly maximum: Quantity<B> & SameAs<A, B> }
  ): boolean
  <A extends Exponents, B extends Exponents>(
    self: Quantity<A> & SameAs<B, A>,
    options: { readonly minimum: Quantity<B>; readonly maximum: Quantity<B> }
  ): boolean
} = dual(
  2,
  (self: Quantity, options: { readonly minimum: Quantity; readonly maximum: Quantity }): boolean =>
    compareSame(self, options.minimum) >= 0 && compareSame(self, options.maximum) <= 0
)

/**
 * Formats a quantity for display as its amount and its unit separated by a
 * space.
 *
 * @see {@link formatWith} for text that `parse` reads back
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const format = (self: Quantity): string => `${BigDecimal.format(self.amount)} ${formatUnit(self.unit)}`

const readQuantity = (lexicon: Lexicon, input: string): Quantity => {
  const parts = input.split(" ")
  if (parts.length > 2) return invalid("expected an amount and at most one unit separated by one space")
  const amount = BigDecimal.fromString(parts[0])
  if (Option.isNone(amount) || parts[0] === "") return invalid(`invalid amount ${JSON.stringify(parts[0])}`)
  return make(amount.value, parts.length === 1 ? one : readUnit(lexicon, parts[1]))
}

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
 * @see {@link formatWith} for the inverse operation
 * @see {@link refine} for typing the result
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const parse: {
  (vocabulary: Vocabulary): (input: string) => Result.Result<Quantity, QuantityError>
  (input: string, vocabulary: Vocabulary): Result.Result<Quantity, QuantityError>
} = dual(
  2,
  (input: string, vocabulary: Vocabulary): Result.Result<Quantity, QuantityError> =>
    withLexicon("Quantity", input, vocabulary, quantitiesCache, readQuantity)
)

/**
 * Reads a quantity from text through a declared vocabulary and throws
 * `QuantityError` for invalid input.
 *
 * @see {@link parse} for non-throwing validation
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const parseUnsafe: {
  (vocabulary: Vocabulary): (input: string) => Quantity
  (input: string, vocabulary: Vocabulary): Quantity
} = dual(2, (input: string, vocabulary: Vocabulary): Quantity => Result.getOrThrow(parse(input, vocabulary)))

const writeQuantity = (lexicon: Lexicon, self: Quantity): string => {
  for (const [name, unit] of lexicon.names) {
    if (UnitEquivalence(unit, self.unit)) return `${BigDecimal.format(self.amount)} ${name}`
  }
  // No token names the unit: write the amount in the base unit with the dimension's normal form
  const amount = BigDecimal.format(convert(self, uncheckedUnit(self.unit.dimension, 0)).amount)
  if (Dimension.isDimensionless(self.unit.dimension)) return amount
  const text = Dimension.format(self.unit.dimension)
  const read = attempt(() => readUnit(lexicon, text))
  if (Result.isFailure(read) || !UnitEquivalence(read.success, uncheckedUnit(self.unit.dimension, 0))) {
    return invalid(`the vocabulary cannot write the unit ${formatUnit(self.unit)}`)
  }
  return `${amount} ${text}`
}

/**
 * Writes a quantity as text that `parse` reads back with the same
 * vocabulary, failing with `QuantityError` when the vocabulary cannot name
 * its unit.
 *
 * **Details**
 *
 * A unit that one of the vocabulary's symbols or dimension names stands for
 * is written with it, symbols first. Any other unit is written in the base
 * unit of its dimension, with the dimension's normal form, which needs every
 * base dimension declared.
 *
 * **Example** (Round-tripping through a vocabulary)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Quantity, Result } from "effect"
 *
 * const EUR = Dimension.make("EUR")
 * const vocabulary = { dimensions: ["EUR", "seat"], symbols: { "k€": Quantity.makeUnit(EUR, 3) } }
 *
 * const price = Quantity.parseUnsafe("1.5 k€/seat", vocabulary)
 *
 * Result.getOrThrow(Quantity.formatWith(price, vocabulary)) // => "1500 EUR·seat^-1"
 * Result.getOrThrow(Quantity.formatWith(Quantity.parseUnsafe("2 k€", vocabulary), vocabulary)) // => "2 k€"
 * ```
 *
 * @see {@link parse} for the inverse operation
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const formatWith: {
  (vocabulary: Vocabulary): (self: Quantity) => Result.Result<string, QuantityError>
  (self: Quantity, vocabulary: Vocabulary): Result.Result<string, QuantityError>
} = dual(
  2,
  (self: Quantity, vocabulary: Vocabulary): Result.Result<string, QuantityError> =>
    Result.flatMap(getLexicon(vocabulary), (lexicon) => attempt(() => writeQuantity(lexicon, self)))
)
