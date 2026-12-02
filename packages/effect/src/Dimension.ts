/**
 * Dimensions of measured values, such as length, `EUR / seat`, or a
 * dimensionless rate, as exponent maps over named base dimensions.
 *
 * A `Dimension` maps each base dimension name to a non-zero integer exponent:
 * `EUR / seat` is `{ EUR: 1, seat: -1 }` and a dimensionless value is `{}`.
 * The representation is canonical (names in ascending order, no zero
 * exponent), so two dimensions are `Equal` exactly when they have the same
 * exponents. Multiplication adds exponents, which makes dimensions an abelian
 * group: `Poste × (Cents / Poste)` is `Cents`. Base dimensions are plain
 * names declared by the application; this module has no built-in SI system.
 *
 * Units and scaled values built on dimensions live in `Quantity`.
 *
 * @stability unstable
 * @since 4.2.1
 */
import * as Data from "./Data.ts"
import * as Equal from "./Equal.ts"
import * as Equ from "./Equivalence.ts"
import { dual } from "./Function.ts"
import * as Hash from "./Hash.ts"
import { type Inspectable, NodeInspectSymbol } from "./Inspectable.ts"
import { type Pipeable, pipeArguments } from "./Pipeable.ts"
import { hasProperty } from "./Predicate.ts"
import * as Result from "./Result.ts"

const TypeId = "~effect/Dimension"
const DimensionErrorTypeId = "~effect/Dimension/DimensionError"

/**
 * Represents a dimension as canonical exponents over named base dimensions.
 *
 * **Details**
 *
 * `exponents` lists each base dimension with a non-zero safe-integer
 * exponent, sorted by name in ascending code-unit order. It is empty for a
 * dimensionless value.
 *
 * **Example** (Reading the exponents of a rate)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * const perSeat = Dimension.divide(Dimension.make("EUR"), Dimension.make("seat"))
 *
 * perSeat.exponents // => [["EUR", 1], ["seat", -1]]
 * Dimension.format(perSeat) // => "EUR·seat^-1"
 * ```
 *
 * @see {@link make} for a base dimension
 * @see {@link parse} for decoding the text form
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Dimension extends Pipeable, Equal.Equal, Inspectable {
  readonly [TypeId]: typeof TypeId
  readonly exponents: ReadonlyArray<readonly [name: string, exponent: number]>
}

/**
 * Error raised for invalid dimension names, exponents, or text.
 *
 * @see {@link isDimensionError} for narrowing unknown values
 * @stability unstable
 * @category errors
 * @since 4.2.1
 */
export class DimensionError extends Data.TaggedError("DimensionError")<{
  readonly message: string
  readonly input?: string
}> {
  readonly [DimensionErrorTypeId]: typeof DimensionErrorTypeId = DimensionErrorTypeId
}

/**
 * Checks whether a value is a `DimensionError`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isDimensionError = (u: unknown): u is DimensionError => hasProperty(u, DimensionErrorTypeId)

const invalid = (message: string): never => {
  throw new DimensionError({ message })
}

type Entries = ReadonlyArray<readonly [string, number]>

const DimensionProto: Omit<Dimension, "exponents"> = {
  [TypeId]: TypeId,
  [Equal.symbol](this: Dimension, that: unknown): boolean {
    return isDimension(that) && Equivalence(this, that)
  },
  [Hash.symbol](this: Dimension): number {
    let h = 0
    for (const [name, e] of this.exponents) h = Hash.combine(Hash.combine(h, Hash.string(name)), e)
    return Hash.optimize(h)
  },
  toString(this: Dimension) {
    return `Dimension(${format(this)})`
  },
  toJSON(this: Dimension) {
    return { _id: "Dimension", value: format(this) }
  },
  [NodeInspectSymbol](this: Dimension) {
    return this.toJSON()
  },
  pipe() {
    return pipeArguments(this, arguments)
  }
}

// `exponents` must already be canonical
const unchecked = (exponents: Entries): Dimension => {
  const self = Object.create(DimensionProto)
  self.exponents = exponents
  return self
}

const checkExponent = (exponent: number): number =>
  Number.isSafeInteger(exponent) ? exponent : invalid(`exponent must be a safe integer, received ${exponent}`)

/** @internal */
export const superscripts: ReadonlyMap<string, string> = new Map([
  ["⁰", "0"],
  ["¹", "1"],
  ["²", "2"],
  ["³", "3"],
  ["⁴", "4"],
  ["⁵", "5"],
  ["⁶", "6"],
  ["⁷", "7"],
  ["⁸", "8"],
  ["⁹", "9"],
  ["⁻", "-"]
])

const reservedName = /[\s·*/^()⁰¹²³⁴⁵⁶⁷⁸⁹⁻]/u

/**
 * Checks whether a string can name a base dimension.
 *
 * **Details**
 *
 * A name is non-empty, is not `"1"` (the text of the dimensionless
 * dimension), and contains no whitespace, separators (`·`, `*`, `/`, `^`, `(`,
 * `)`), or superscript digits, so every formatted dimension parses back to
 * itself.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isValidName = (name: string): boolean => name.length > 0 && name !== "1" && !reservedName.test(name)

const checkName = (name: string): string =>
  isValidName(name) ? name : invalid(`invalid base dimension name ${JSON.stringify(name)}`)

/**
 * Checks whether a value is a `Dimension`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isDimension = (u: unknown): u is Dimension => hasProperty(u, TypeId)

/**
 * The dimension of plain numbers and rates, with no exponents.
 *
 * @stability unstable
 * @category constants
 * @since 4.2.1
 */
export const dimensionless: Dimension = unchecked([])

/**
 * Creates a base dimension and throws `DimensionError` for an invalid name.
 *
 * **Example** (Declaring base dimensions)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * Dimension.format(Dimension.make("m")) // => "m"
 * ```
 *
 * @see {@link isValidName} for the naming rules
 * @see {@link fromExponents} for several base dimensions at once
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const make = (name: string): Dimension => unchecked([[checkName(name), 1]])

/**
 * Creates a dimension from exponents by name and throws `DimensionError` for
 * an invalid name or a non-integer exponent.
 *
 * **Details**
 *
 * Zero exponents are dropped, so the result is canonical whatever the order
 * of the record's keys.
 *
 * **Example** (Building a dimension from a record)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * Dimension.format(Dimension.fromExponents({ s: -2, m: 1, kg: 1, A: 0 })) // => "kg·m·s^-2"
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const fromExponents = (exponents: Readonly<Record<string, number>>): Dimension =>
  fromEntries(Object.entries(exponents))

// Sums the exponents of repeated names, so `m·m` and `m^2` agree
const fromEntries = (entries: Entries): Dimension => {
  const sums = new Map<string, number>()
  for (const [name, exponent] of entries) {
    checkName(name)
    sums.set(name, checkExponent((sums.get(name) ?? 0) + checkExponent(exponent)))
  }
  const out: Array<readonly [string, number]> = []
  for (const name of [...sums.keys()].sort()) {
    const exponent = sums.get(name)!
    if (exponent !== 0) out.push([name, exponent])
  }
  return out.length === 0 ? dimensionless : unchecked(out)
}

/**
 * Returns the exponent of a base dimension, `0` when it is absent.
 *
 * @stability unstable
 * @category getters
 * @since 4.2.1
 */
export const exponent: {
  (name: string): (self: Dimension) => number
  (self: Dimension, name: string): number
} = dual(2, (self: Dimension, name: string): number => {
  for (const [n, e] of self.exponents) {
    if (n === name) return e
  }
  return 0
})

/**
 * Checks whether a dimension has no exponents.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isDimensionless = (self: Dimension): boolean => self.exponents.length === 0

/**
 * Multiplies two dimensions, adding their exponents.
 *
 * **Details**
 *
 * Runs in time linear in the number of base dimensions and throws
 * `DimensionError` when an exponent leaves the safe-integer range.
 *
 * **Example** (Cancelling a rate)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * const seat = Dimension.make("seat")
 * const perSeat = Dimension.divide(Dimension.make("EUR"), seat)
 *
 * Dimension.format(Dimension.multiply(seat, perSeat)) // => "EUR"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const multiply: {
  (that: Dimension): (self: Dimension) => Dimension
  (self: Dimension, that: Dimension): Dimension
} = dual(2, (self: Dimension, that: Dimension): Dimension => {
  const xs = self.exponents
  const ys = that.exponents
  if (xs.length === 0) return that
  if (ys.length === 0) return self
  const out: Array<readonly [string, number]> = []
  let i = 0
  let j = 0
  while (i < xs.length && j < ys.length) {
    const x = xs[i]
    const y = ys[j]
    if (x[0] < y[0]) {
      out.push(x)
      i++
    } else if (y[0] < x[0]) {
      out.push(y)
      j++
    } else {
      const sum = checkExponent(x[1] + y[1])
      if (sum !== 0) out.push([x[0], sum])
      i++
      j++
    }
  }
  while (i < xs.length) out.push(xs[i++])
  while (j < ys.length) out.push(ys[j++])
  return out.length === 0 ? dimensionless : unchecked(out)
})

/**
 * Raises a dimension to an integer power, multiplying every exponent.
 *
 * **Details**
 *
 * Throws `DimensionError` when the power is not a safe integer or an exponent
 * leaves the safe-integer range. Power `0` gives `dimensionless`.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const pow: {
  (n: number): (self: Dimension) => Dimension
  (self: Dimension, n: number): Dimension
} = dual(2, (self: Dimension, n: number): Dimension => {
  checkExponent(n)
  if (n === 0) return dimensionless
  if (n === 1) return self
  return unchecked(self.exponents.map(([name, e]) => [name, checkExponent(n * e)] as const))
})

/**
 * Inverts a dimension, negating every exponent.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const invert = (self: Dimension): Dimension => pow(self, -1)

/**
 * Divides one dimension by another, subtracting exponents.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divide: {
  (that: Dimension): (self: Dimension) => Dimension
  (self: Dimension, that: Dimension): Dimension
} = dual(2, (self: Dimension, that: Dimension): Dimension => multiply(self, invert(that)))

/**
 * Provides structural equivalence for dimensions: equal exponents for every
 * base dimension.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Equivalence: Equ.Equivalence<Dimension> = Equ.make((self, that) => {
  const xs = self.exponents
  const ys = that.exponents
  if (xs.length !== ys.length) return false
  for (let i = 0; i < xs.length; i++) {
    if (xs[i][0] !== ys[i][0] || xs[i][1] !== ys[i][1]) return false
  }
  return true
})

/**
 * Checks whether two dimensions have the same exponents.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const equals: {
  (that: Dimension): (self: Dimension) => boolean
  (self: Dimension, that: Dimension): boolean
} = dual(2, Equivalence)

/**
 * Formats a dimension in its normal form: entries in name order joined by
 * `·`, each `name` or `name^exponent`, and `"1"` for `dimensionless`.
 *
 * **Example** (Formatting a dimension)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * Dimension.format(Dimension.fromExponents({ m: 2, l: 1 })) // => "l·m^2"
 * Dimension.format(Dimension.dimensionless) // => "1"
 * ```
 *
 * @see {@link parse} for the inverse operation
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const format = (self: Dimension): string =>
  self.exponents.length === 0
    ? "1"
    : self.exponents.map(([name, e]) => e === 1 ? name : `${name}^${e}`).join("·")

/** @internal */
export const parseExponent = (input: string): number =>
  /^-?\d+$/.test(input) ? checkExponent(Number(input)) : invalid(`invalid exponent ${JSON.stringify(input)}`)

const parseEntry = (input: string): readonly [string, number] => {
  const parts = input.split("^")
  switch (parts.length) {
    case 1:
      return [checkName(parts[0]), 1]
    case 2:
      return [checkName(parts[0]), parseExponent(parts[1])]
    default:
      return invalid(`invalid entry ${JSON.stringify(input)}`)
  }
}

const parseOrThrow = (input: string): Dimension =>
  input === "1" ? dimensionless : fromEntries(input.split("·").map(parseEntry))

/**
 * Parses the text form of a dimension, failing with `DimensionError` for
 * invalid names, exponents, or separators.
 *
 * **Details**
 *
 * Accepts `"1"` or entries joined by `·`, each `name` or `name^exponent` with
 * an optional `-` sign and decimal digits. Repeated names are combined and
 * zero exponents dropped, so `"m·m"` and `"m^2"` parse to the same
 * dimension. No whitespace is allowed.
 *
 * **Example** (Round-tripping the text form)
 *
 * ```ts import.meta.vitest
 * import { Dimension, Result } from "effect"
 *
 * const dimension = Dimension.parseUnsafe("Cents·Poste^-1")
 *
 * Dimension.format(dimension) // => "Cents·Poste^-1"
 * Result.isFailure(Dimension.parse("m · s")) // => true
 * ```
 *
 * @see {@link format} for the inverse operation
 * @see {@link parseUnsafe} for throwing validation
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const parse = (input: string): Result.Result<Dimension, DimensionError> =>
  Result.mapError(
    Result.try({
      try: () => parseOrThrow(input),
      catch: (error) => {
        if (!isDimensionError(error)) throw error
        return error
      }
    }),
    (error) => new DimensionError({ message: `Invalid Dimension ${JSON.stringify(input)}: ${error.message}`, input })
  )

/**
 * Parses the text form of a dimension and throws `DimensionError` for invalid
 * input.
 *
 * @see {@link parse} for non-throwing validation
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const parseUnsafe = (input: string): Dimension => Result.getOrThrow(parse(input))
