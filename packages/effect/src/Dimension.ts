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
import type * as Brand from "./Brand.ts"
import * as Data from "./Data.ts"
import * as Equal from "./Equal.ts"
import * as Equ from "./Equivalence.ts"
import { dual } from "./Function.ts"
import * as Hash from "./Hash.ts"
import type { Inspectable } from "./Inspectable.ts"
import * as internal from "./internal/dimension.ts"
import * as order from "./Order.ts"
import type { Pipeable } from "./Pipeable.ts"
import { hasProperty } from "./Predicate.ts"
import * as Reducer from "./Reducer.ts"
import * as Result from "./Result.ts"
import type * as Types from "./Types.ts"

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
export interface Dimension<out D extends Exponents = Exponents> extends Pipeable, Equal.Equal, Inspectable {
  readonly [TypeId]: { readonly _D: Types.Covariant<D> }
  readonly exponents: ReadonlyArray<readonly [name: string, exponent: number]>
}

/**
 * Exponents by base dimension name: the type parameter of `Dimension`.
 *
 * **Details**
 *
 * A literal type such as `{ readonly EUR: 1; readonly seat: -1 }` tracks a
 * dimension at compile time. `Exponents` itself stands for a dimension known
 * only at runtime, such as one parsed from text.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type Exponents = { readonly [name: string]: number }

// Exact integer arithmetic on literal exponents, by tuple length; magnitudes
// above 64 and non-literal exponents widen to `number`.
type Tuple<N extends number, T extends Array<0> = []> = T["length"] extends N ? T
  : T["length"] extends 64 ? Array<0>
  : Tuple<N, [...T, 0]>
type IsNegative<N extends number> = `${N}` extends `-${string}` ? true : false
type Abs<N extends number> = `${N}` extends `-${infer P extends number}` ? P : N
type Negate<N extends number> = number extends N ? number
  : N extends 0 ? 0
  : `${N}` extends `-${infer P extends number}` ? P
  : `-${N}` extends `${infer M extends number}` ? M
  : number
type AsNumber<T> = T extends number ? T : number
type AsExponents<T> = T extends Exponents ? T : Exponents
type AddNatural<A extends number, B extends number> = AsNumber<[...Tuple<A>, ...Tuple<B>]["length"]>
type SubtractNatural<A extends number, B extends number> = Tuple<A> extends [...Tuple<B>, ...infer R] ? R["length"]
  : Tuple<B> extends [...Tuple<A>, ...infer R] ? Negate<R["length"]>
  : number
type Add<A extends number, B extends number> = number extends A ? number
  : number extends B ? number
  : IsNegative<A> extends true ? IsNegative<B> extends true ? Negate<AddNatural<Abs<A>, Abs<B>>>
    : SubtractNatural<B, Abs<A>>
  : IsNegative<B> extends true ? SubtractNatural<A, Abs<B>>
  : AddNatural<A, B>
type Get<A extends Exponents, K> = K extends keyof A ? AsNumber<A[K]> : 0
type IsWide<A extends Exponents> = string extends keyof A ? true : false

/**
 * The exponents of a product of two dimensions: exponents add and zeros
 * drop out.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type Multiply<A extends Exponents, B extends Exponents> = IsWide<A> extends true ? Exponents
  : IsWide<B> extends true ? Exponents
  : AsExponents<
    {
      readonly [K in keyof A | keyof B as Add<Get<A, K>, Get<B, K>> extends 0 ? never : K]: Add<Get<A, K>, Get<B, K>>
    }
  >

/**
 * The exponents of an inverted dimension: every exponent negated.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type Invert<A extends Exponents> = IsWide<A> extends true ? Exponents
  : { readonly [K in keyof A]: Negate<A[K]> }

/**
 * The exponents of a quotient of two dimensions.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type Divide<A extends Exponents, B extends Exponents> = Multiply<A, Invert<B>>

type PowNatural<A extends Exponents, N extends number, Acc extends Exponents = {}, C extends Array<0> = []> =
  C["length"] extends N ? Acc
    : C["length"] extends 16 ? Exponents
    : PowNatural<A, N, AsExponents<Multiply<Acc, A>>, [...C, 0]>

/**
 * The exponents of a dimension raised to a literal integer power; powers
 * above 16 in magnitude or not literal widen to `Exponents`.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type Pow<A extends Exponents, N extends number> = number extends N ? Exponents
  : IsNegative<N> extends true ? Invert<AsExponents<PowNatural<A, Abs<N>>>>
  : AsExponents<PowNatural<A, N>>

/**
 * Whether two exponent types denote the same dimension: the same names with
 * the same exponents.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type IsSame<A extends Exponents, B extends Exponents> = [A] extends [B]
  ? [B] extends [A] ? [keyof A] extends [keyof B] ? [keyof B] extends [keyof A] ? true : false : false : false
  : false

/**
 * Constrains an argument to the dimension `A`, reporting a mismatch at
 * compile time.
 *
 * @stability unstable
 * @category utility types
 * @since 4.2.1
 */
export type SameAs<A extends Exponents, B extends Exponents> = IsSame<A, B> extends true ? unknown
  : { readonly "dimension mismatch": { readonly expected: A; readonly received: B } }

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

const variance = { _D: (_: never) => _ }

// Dimensions are interned: each distinct dimension is one object, so equality
// is usually a pointer comparison, and the object carries its hash and caches
// of its inverse, its products, and (for `Quantity`) its units. Caches are
// bounded, and past `internLimit` distinct dimensions new ones are built
// uninterned, which stays correct since equality falls back to the exponents.
const internLimit = 4096
const productLimit = 64

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
interface DimensionImpl extends Omit<Dimension, "pipe"> {}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
class DimensionImpl extends internal.Value {
  readonly exponents: Entries
  readonly hash: number
  inverse: DimensionImpl | undefined = undefined
  products: Map<DimensionImpl, DimensionImpl> | undefined = undefined
  // Its text, written once: dimensions are interned
  text: string | undefined = undefined;
  [internal.unitsSlot]: Map<number, unknown> | undefined = undefined
  constructor(exponents: Entries, hash: number) {
    super()
    this.exponents = exponents
    this.hash = hash
  }
  get [TypeId]() {
    return variance
  }
  [Equal.symbol](that: unknown): boolean {
    return isDimension(that) && Equivalence(this, that)
  }
  [Hash.symbol](): number {
    return this.hash
  }
  override toString() {
    return `Dimension(${format(this)})`
  }
  toJSON() {
    return { _id: "Dimension", value: format(this) }
  }
}

const hashEntries = (entries: Entries): number => {
  let h = 5381
  for (let i = 0; i < entries.length; i++) {
    h = Hash.combine(Hash.combine(h, Hash.string(entries[i][0])), entries[i][1])
  }
  return Hash.optimize(h)
}

const sameEntries = (xs: Entries, ys: Entries): boolean => {
  if (xs.length !== ys.length) return false
  for (let i = 0; i < xs.length; i++) {
    if (xs[i][0] !== ys[i][0] || xs[i][1] !== ys[i][1]) return false
  }
  return true
}

const interned = new Map<number, DimensionImpl | Array<DimensionImpl>>()
let internedCount = 0

// `exponents` must already be canonical; returns the interned dimension with these exponents
const unchecked = <D extends Exponents>(exponents: Entries): Dimension<D> => {
  const hash = hashEntries(exponents)
  const bucket = interned.get(hash)
  if (bucket !== undefined) {
    if (bucket instanceof DimensionImpl) {
      if (sameEntries(bucket.exponents, exponents)) return bucket as any
    } else {
      for (const d of bucket) if (sameEntries(d.exponents, exponents)) return d as any
    }
  }
  const self = new DimensionImpl(exponents, hash)
  if (internedCount < internLimit) {
    internedCount++
    if (bucket === undefined) interned.set(hash, self)
    else if (bucket instanceof DimensionImpl) interned.set(hash, [bucket, self])
    else bucket.push(self)
  }
  return self as any
}

const checkExponent = (exponent: number): number =>
  Number.isSafeInteger(exponent) ? exponent : invalid(`exponent must be a safe integer, received ${exponent}`)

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
export const isValidName = (name: string): name is Name => name.length > 0 && name !== "1" && !reservedName.test(name)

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
export const dimensionless: Dimension<{}> = unchecked([])

/**
 * Creates a base dimension from a valid name: a literal, checked at compile
 * time, or a `Name` that `isValidName` has checked.
 *
 * **Example** (Declaring base dimensions)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * Dimension.format(Dimension.make("m")) // => "m"
 *
 * const input: string = JSON.parse(`"seat"`)
 * if (Dimension.isValidName(input)) {
 *   Dimension.format(Dimension.make(input)) // => "seat"
 * }
 * ```
 *
 * @see {@link isValidName} for the naming rules
 * @see {@link fromExponents} for several base dimensions at once
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const make: {
  (name: Name): Dimension
  <const N extends string>(name: N & ValidName<N>): Dimension<{ readonly [K in N]: 1 }>
} = ((name: string): Dimension => unchecked([[checkName(name), 1]])) as any

/**
 * A valid base dimension name, checked by `isValidName`: a name known only at
 * runtime becomes one there, so no dimension of an invalid name can be built.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export type Name = Brand.Branded<string, "effect/Dimension/Name">

// Characters a name cannot hold: whitespace, and those of the dimension syntax
type Reserved =
  | " "
  | "\t"
  | "\n"
  | "\v"
  | "\f"
  | "\r"
  | "\u00A0"
  | "\u1680"
  | "\u2000"
  | "\u2001"
  | "\u2002"
  | "\u2003"
  | "\u2004"
  | "\u2005"
  | "\u2006"
  | "\u2007"
  | "\u2008"
  | "\u2009"
  | "\u200A"
  | "\u2028"
  | "\u2029"
  | "\u202F"
  | "\u205F"
  | "\u3000"
  | "\uFEFF"
  | "·"
  | "*"
  | "/"
  | "^"
  | "("
  | ")"
  | "⁰"
  | "¹"
  | "²"
  | "³"
  | "⁴"
  | "⁵"
  | "⁶"
  | "⁷"
  | "⁸"
  | "⁹"
  | "⁻"

// A base dimension name known at compile time and valid: names known only at runtime go through `parse`
type ValidName<N> = string extends N ?
  { readonly "a name known only at runtime: check it with Dimension.isValidName": N }
  : N extends "" | "1" | `${string}${Reserved}${string}` ? { readonly "invalid base dimension name": N }
  : unknown

// An exponent known at compile time and an integer
type IntegerLiteral<N> = number extends N ? { readonly "an exponent known only at runtime: use Dimension.parse": N }
  : `${N & number}` extends `${string}.${string}` | `${string}e${string}` ? { readonly "not an integer": N }
  : TooLong<`${N & number}`> extends true ? { readonly "16 digits or more: use Dimension.parse": N }
  : unknown

// 16 digits or more: past what a safe integer always holds
type TooLong<S extends string> = S extends `-${infer R}` ? TooLong<R>
  : S extends
    `${infer _0}${infer _1}${infer _2}${infer _3}${infer _4}${infer _5}${infer _6}${infer _7}${infer _8}${infer _9}${infer _10}${infer _11}${infer _12}${infer _13}${infer _14}${infer _15}${infer _Rest}` ?
    true
  : false

// Exponents known at compile time: valid names, integer exponents
type ValidExponents<E> = string extends keyof E ? { readonly "exponents known only at runtime: use Dimension.parse": E }
  // The invalid entries themselves: a valid one must not hide them, and no entry at all is valid
  : { [K in keyof E]: unknown extends ValidName<K> & IntegerLiteral<E[K]> ? never : K }[keyof E] extends infer C ?
    [C] extends [never] ? unknown : { readonly "invalid exponents": C }
  : unknown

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
export const fromExponents = <const E extends Exponents>(
  exponents: E & ValidExponents<E>
): Dimension<{ readonly [K in keyof E as E[K] extends 0 ? never : K]: E[K] }> =>
  fromEntries(Object.entries(exponents)) as any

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
  <B extends Exponents>(that: Dimension<B>): <A extends Exponents>(self: Dimension<A>) => Dimension<Multiply<A, B>>
  <A extends Exponents, B extends Exponents>(self: Dimension<A>, that: Dimension<B>): Dimension<Multiply<A, B>>
} = dual(2, (self: DimensionImpl, that: DimensionImpl): Dimension => {
  const xs = self.exponents
  const ys = that.exponents
  if (xs.length === 0) return that
  if (ys.length === 0) return self
  let products = self.products
  const cached = products?.get(that)
  if (cached !== undefined) return cached
  const product = mergeEntries(xs, ys) as DimensionImpl
  if (products === undefined) products = self.products = new Map()
  if (products.size < productLimit) products.set(that, product)
  return product
})

const mergeEntries = (xs: Entries, ys: Entries): Dimension => {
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
}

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
  <const N extends number>(n: N & IntegerLiteral<N>): <A extends Exponents>(self: Dimension<A>) => Dimension<Pow<A, N>>
  <A extends Exponents, const N extends number>(self: Dimension<A>, n: N & IntegerLiteral<N>): Dimension<Pow<A, N>>
} = dual(2, (self: DimensionImpl, n: number): Dimension => {
  checkExponent(n)
  if (n === 0) return dimensionless
  if (n === 1) return self
  if (n === -1) {
    if (self.inverse === undefined) {
      const inverse = unchecked(self.exponents.map(([name, e]) => [name, -e] as const)) as DimensionImpl
      self.inverse = inverse
      inverse.inverse = self
    }
    return self.inverse
  }
  return unchecked(self.exponents.map(([name, e]) => [name, checkExponent(n * e)] as const))
})

/**
 * Inverts a dimension, negating every exponent.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const invert = <A extends Exponents>(self: Dimension<A>): Dimension<Invert<A>> => pow(self, -1) as any

/**
 * Divides one dimension by another, subtracting exponents.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const divide: {
  <B extends Exponents>(that: Dimension<B>): <A extends Exponents>(self: Dimension<A>) => Dimension<Divide<A, B>>
  <A extends Exponents, B extends Exponents>(self: Dimension<A>, that: Dimension<B>): Dimension<Divide<A, B>>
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
  if ((self as DimensionImpl).hash !== (that as DimensionImpl).hash) return false
  const xs = self.exponents
  const ys = that.exponents
  if (xs.length !== ys.length) return false
  for (let i = 0; i < xs.length; i++) {
    if (xs[i][0] !== ys[i][0] || xs[i][1] !== ys[i][1]) return false
  }
  return true
})

/**
 * Orders dimensions by their exponents, comparing entries name by name, so
 * dimensions can be sorted or used as ordered keys.
 *
 * **Details**
 *
 * The order is total and agrees with `Equivalence`, but it carries no
 * physical meaning: it only makes sorting deterministic.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Order: order.Order<Dimension> = order.make((self, that) => {
  const xs = self.exponents
  const ys = that.exponents
  const length = Math.min(xs.length, ys.length)
  for (let i = 0; i < length; i++) {
    const [name, e] = xs[i]
    const [thatName, thatE] = ys[i]
    if (name !== thatName) return name < thatName ? -1 : 1
    if (e !== thatE) return e < thatE ? -1 : 1
  }
  return xs.length === ys.length ? 0 : xs.length < ys.length ? -1 : 1
})

/**
 * Reducer that multiplies dimensions, starting from `dimensionless`.
 *
 * **Example** (The dimension of a product of factors)
 *
 * ```ts import.meta.vitest
 * import { Dimension } from "effect"
 *
 * const factors = ["EUR", "seat^-1", "month^-1", "month"].map(Dimension.parseUnsafe)
 *
 * Dimension.format(Dimension.ReducerMultiply.combineAll(factors)) // => "EUR·seat^-1"
 * ```
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const ReducerMultiply: Reducer.Reducer<Dimension> = Reducer.make<Dimension>(
  (self, that) => multiply(self, that),
  dimensionless
)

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
export const format = (self: Dimension): string => {
  const impl = self as DimensionImpl
  return impl.text ?? (impl.text = writeDimension(self))
}

const writeDimension = (self: Dimension): string =>
  self.exponents.length === 0
    ? "1"
    : self.exponents.map(([name, e]) => e === 1 ? name : `${name}^${e}`).join("·")

const parseExponent = (input: string): number =>
  internal.readExponent(input) ?? invalid(`invalid exponent ${JSON.stringify(input)}`)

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
  parsed.get(input) ?? parseAndCache(input)

// Parse results by input, bounded: dimensions are immutable, so they are shared
const parsed = new Map<string, Result.Result<Dimension, DimensionError>>()
const parsedLimit = 1024
const cachedLength = 256

const parseAndCache = (input: string): Result.Result<Dimension, DimensionError> => {
  const result = Result.mapError(
    Result.try({
      try: () => parseOrThrow(input),
      catch: (error) => {
        if (!isDimensionError(error)) throw error
        return error
      }
    }),
    (error) => new DimensionError({ message: `Invalid Dimension ${JSON.stringify(input)}: ${error.message}`, input })
  )
  // Short inputs only: a cache must not keep large attacker-chosen strings alive
  if (parsed.size < parsedLimit && input.length <= cachedLength) parsed.set(input, result)
  return result
}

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
