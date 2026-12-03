/**
 * Points on affine scales, such as temperature readings in `°C` or `°F`,
 * kept apart from quantities, which are amounts.
 *
 * **The model**
 *
 * A reading of 20 °C is a point, not an amount: adding two readings
 * (`20 °C + 68 °F`) has no meaning, and "twice as hot as 10 °C" depends on
 * where the scale puts its zero. What is meaningful:
 *
 * - point − point: a `Quantity`, the difference (`30 °C − 20 °C` is `10 K`);
 * - point + quantity: a point (`20 °C + 10 K` is `30 °C`);
 * - comparing points, and converting a point to another scale.
 *
 * A `Scale` is a unit for its degrees and an origin, its zero, as a quantity
 * of the dimension: Celsius has kelvin degrees and its zero at `273.15 K`;
 * Fahrenheit has degrees of `5/9 K` and its zero at `459.67` of those degrees.
 * Converting a point moves its zero; converting a difference does not, which
 * is why points and quantities are different types: the same unit can hold
 * either, and they convert differently.
 *
 * Everything is exact, as in `Quantity`: a conversion whose result has no
 * finite decimal (`100 °F` in Celsius) is `"non-terminating"`, and
 * `convertRounded` rounds explicitly.
 *
 * @stability unstable
 * @since 4.2.1
 */
import * as BigDecimal from "./BigDecimal.ts"
import * as Dimension from "./Dimension.ts"
import * as Equal from "./Equal.ts"
import { dual } from "./Function.ts"
import * as Hash from "./Hash.ts"
import type { Inspectable } from "./Inspectable.ts"
import * as unchecked from "./internal/quantity.ts"
import * as order from "./Order.ts"
import type { Pipeable } from "./Pipeable.ts"
import { pipeArguments } from "./Pipeable.ts"
import { hasProperty } from "./Predicate.ts"
import * as Quantity from "./Quantity.ts"

type Exponents = Dimension.Exponents

const TypeId = "~effect/QuantityPoint"

const ScaleTypeId = "~effect/QuantityPoint/Scale"

/**
 * Represents an affine scale: a unit for its degrees, an origin (its zero, as
 * a quantity of the dimension), and the symbol its points are written with.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Scale<out D extends Exponents = Exponents> extends Pipeable, Inspectable {
  readonly [ScaleTypeId]: { readonly _D: (_: never) => D }
  readonly unit: Quantity.Unit<D>
  readonly origin: Quantity.Quantity<D>
  readonly symbol: string
  /** The lowest point of the scale, as a quantity from the dimension's zero, if it has one (`0 K`). */
  readonly lowest?: Quantity.Quantity<D> | undefined
}

/**
 * Represents a point on an affine scale: an amount of the scale's degrees
 * from its zero.
 *
 * **Details**
 *
 * Equality, order and hashing compare the point denoted, whatever its scale:
 * `0 °C` and `32 °F` are `Equal`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.1
 */
export interface Point<out D extends Exponents = Exponents> extends Pipeable, Equal.Equal, Inspectable {
  readonly [TypeId]: { readonly _D: (_: never) => D }
  readonly scale: Scale<D>
  /** The point's distance from its scale's zero, as a quantity. */
  readonly offset: Quantity.Quantity<D>
}

const variance = { _D: (_: never) => _ }

class ScaleImpl {
  readonly unit: Quantity.Unit
  readonly origin: Quantity.Quantity
  readonly symbol: string
  readonly lowest: Quantity.Quantity | undefined
  constructor(unit: Quantity.Unit, origin: Quantity.Quantity, symbol: string, lowest: Quantity.Quantity | undefined) {
    this.unit = unit
    this.origin = origin
    this.symbol = symbol
    this.lowest = lowest
  }
  get [ScaleTypeId]() {
    return variance
  }
  pipe() {
    return pipeArguments(this, arguments)
  }
  toString() {
    return `Scale(${this.symbol})`
  }
  toJSON() {
    return {
      _id: "Scale",
      symbol: this.symbol,
      unit: Quantity.formatUnit(this.unit),
      origin: Quantity.format(this.origin)
    }
  }
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return this.toJSON()
  }
}

class PointImpl {
  readonly scale: Scale
  readonly offset: Quantity.Quantity
  // The point denoted, worked out once when the point is made: a point too far from its scale's origin to be
  // denoted exactly is refused then, so equality, hashing and order never fail
  readonly denoted: Quantity.Quantity
  constructor(scale: Scale, offset: Quantity.Quantity) {
    this.scale = scale
    this.offset = offset
    this.denoted = unchecked.sum(offset, scale.origin)
  }
  get [TypeId]() {
    return variance
  }
  [Equal.symbol](that: unknown): boolean {
    return isPoint(that) && Equivalence(this as unknown as Point, that)
  }
  [Hash.symbol](): number {
    return Quantity.hash(absolute(this as unknown as Point))
  }
  pipe() {
    return pipeArguments(this, arguments)
  }
  toString() {
    return `Point(${format(this as unknown as Point)})`
  }
  toJSON() {
    return { _id: "Point", point: format(this as unknown as Point) }
  }
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return this.toJSON()
  }
}

/**
 * Checks whether a value is a `Point`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isPoint = (u: unknown): u is Point => hasProperty(u, TypeId)

/**
 * Checks whether a value is a `Scale`.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.1
 */
export const isScale = (u: unknown): u is Scale => hasProperty(u, ScaleTypeId)

/**
 * Creates an affine scale from the unit of its degrees, its zero as a
 * quantity of the dimension, and the symbol its points are written with;
 * optionally its lowest point, as a quantity from the dimension's zero
 * (`0 K` for temperatures): no point of the scale is below it.
 *
 * **Details**
 *
 * Throws `QuantityError` when the origin or the lowest point is not of the
 * unit's dimension (reachable only from untyped code).
 *
 * **Example** (Kelvin, Celsius, and Fahrenheit)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Dimension, Quantity, QuantityPoint } from "effect"
 *
 * const K = Quantity.makeUnit(Dimension.make("K"))
 * // 5/9 K: positive amounts define units
 * const fiveKelvin = Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(5n), K))
 * const nine = Quantity.defineUnit(Quantity.make(BigDecimal.fromBigInt(9n), Quantity.one))
 * if (!Quantity.isDefined(fiveKelvin) || !Quantity.isDefined(nine)) throw new Error("not positive")
 * const degreeF = Quantity.divideUnit(fiveKelvin, nine)
 * const zero = { lowest: Quantity.make(BigDecimal.fromBigInt(0n), K) }
 * const kelvin = QuantityPoint.makeScale(K, Quantity.make(BigDecimal.fromBigInt(0n), K), "K", zero)
 * const celsius = QuantityPoint.makeScale(K, Quantity.make(BigDecimal.fromStringUnsafe("273.15"), K), "°C", zero)
 * const fahrenheit = QuantityPoint.makeScale(degreeF, Quantity.make(BigDecimal.fromStringUnsafe("459.67"), degreeF), "°F", zero)
 *
 * const boiling = QuantityPoint.makeUnsafe(BigDecimal.fromBigInt(100n), celsius)
 * const inFahrenheit = QuantityPoint.convert(boiling, fahrenheit)
 * Quantity.isDefined(inFahrenheit) && QuantityPoint.format(inFahrenheit) // => "212 °F"
 * const inKelvin = QuantityPoint.convert(boiling, kelvin)
 * Quantity.isDefined(inKelvin) && QuantityPoint.format(inKelvin) // => "373.15 K"
 * QuantityPoint.make(BigDecimal.fromBigInt(-300n), celsius) // => "out-of-domain"
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const makeScale = <D extends Exponents>(
  unit: Quantity.Unit<D>,
  origin: Quantity.Quantity<NoInfer<D>>,
  symbol: string,
  options?: { readonly lowest?: Quantity.Quantity<NoInfer<D>> | undefined } | undefined
): Scale<D> => {
  const lowest = options?.lowest
  for (const [name, q] of [["origin", origin], ["lowest point", lowest]] as const) {
    if (q !== undefined && !Dimension.equals(q.unit.dimension, unit.dimension)) {
      throw new Quantity.QuantityError({
        message: `the ${name} ${Quantity.format(q)} is not of the dimension of ${Quantity.formatUnit(unit)}`
      })
    }
  }
  return new ScaleImpl(unit, origin, symbol, lowest) as unknown as Scale<D>
}

// A point on a scale, its offset from the scale's origin given, unless below the scale's lowest point
const pointIn = (scale: Scale, offset: Quantity.Quantity): Quantity.Outcome<Point, "out-of-domain"> => {
  const point = pointOn(scale, offset)
  return scale.lowest !== undefined && Quantity.Order(absolute(point), scale.lowest) < 0 ? "out-of-domain" : point
}

// A point on a scale, its offset from the scale's origin given
const pointOn = (scale: Scale, offset: Quantity.Quantity): Point => new PointImpl(scale, offset) as unknown as Point

// A point's offset from the origin of a scale of its dimension, in its own unit
const fromOrigin = (self: Point, scale: Scale): Quantity.Quantity => unchecked.subtract(absolute(self), scale.origin)

/**
 * Creates a point from an amount of a scale's degrees: `"out-of-domain"`
 * below the scale's lowest point (`-300 °C`).
 *
 * @see {@link makeUnsafe} for a point known to be on its scale
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const make = <D extends Exponents>(
  amount: BigDecimal.BigDecimal,
  scale: Scale<D>
): Quantity.Outcome<Point<D>, "out-of-domain"> =>
  pointIn(scale, Quantity.make(amount, scale.unit)) as Quantity.Outcome<Point<D>, "out-of-domain">

/**
 * Creates a point from an amount of a scale's degrees, throwing
 * `QuantityError` below the scale's lowest point.
 *
 * **When to use**
 *
 * Use for constants known to be on their scale.
 *
 * @see {@link make} for points that may be below the scale's lowest point
 * @stability unstable
 * @category constructors
 * @since 4.2.1
 */
export const makeUnsafe = <D extends Exponents>(amount: BigDecimal.BigDecimal, scale: Scale<D>): Point<D> => {
  const point = make(amount, scale)
  if (typeof point === "string") {
    throw new Quantity.QuantityError({
      message: `${BigDecimal.format(amount)} ${scale.symbol} is below the lowest point of its scale`
    })
  }
  return point
}

/**
 * The point as a quantity from the dimension's zero: `20 °C` is `293.15 K`.
 *
 * @stability unstable
 * @category getters
 * @since 4.2.1
 */
export const absolute = <D extends Exponents>(self: Point<D>): Quantity.Quantity<D> =>
  (self as unknown as PointImpl).denoted as Quantity.Quantity<D>

/**
 * The amount of the scale's degrees the point is at, when it has a finite
 * decimal: a point moved by a quantity in another unit may not (`0 °C` moved
 * by `1` degree Fahrenheit is at `5/9` degree Celsius).
 *
 * @stability unstable
 * @category getters
 * @since 4.2.1
 */
export const amount = (self: Point): Quantity.Outcome<BigDecimal.BigDecimal, "non-terminating"> => {
  const offset = unchecked.convert(self.offset, self.scale.unit)
  return typeof offset === "string" ? offset : offset.amount
}

/**
 * The difference between two points of one dimension, a quantity: `30 °C`
 * minus `68 °F` is `10 K`.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const difference: {
  <E extends Exponents>(
    that: Point<E>
  ): <D extends Exponents>(self: Point<D> & Dimension.SameAs<E, D>) => Quantity.Quantity<D>
  <D extends Exponents, E extends Exponents>(
    self: Point<D>,
    that: Point<E> & Dimension.SameAs<D, E>
  ): Quantity.Quantity<D>
} = dual(2, (self: Point, that: Point): Quantity.Quantity => {
  // Same scale: the offsets alone, in the scale's unit
  if (self.scale === that.scale) return unchecked.subtract(self.offset, that.offset)
  return unchecked.sum(
    unchecked.subtract(self.offset, that.offset),
    unchecked.subtract(self.scale.origin, that.scale.origin)
  )
})

/**
 * Moves a point by a quantity of its dimension: `20 °C` moved by `10 K` is
 * `30 °C`; `"out-of-domain"` below the scale's lowest point.
 *
 * @stability unstable
 * @category math
 * @since 4.2.1
 */
export const translate: {
  <E extends Exponents>(
    by: Quantity.Quantity<E>
  ): <D extends Exponents>(self: Point<D> & Dimension.SameAs<E, D>) => Quantity.Outcome<Point<D>, "out-of-domain">
  <D extends Exponents, E extends Exponents>(
    self: Point<D>,
    by: Quantity.Quantity<E> & Dimension.SameAs<D, E>
  ): Quantity.Outcome<Point<D>, "out-of-domain">
} = dual(
  2,
  (self: Point, by: Quantity.Quantity): Quantity.Outcome<Point, "out-of-domain"> =>
    pointIn(self.scale, unchecked.sum(self.offset, by))
)

/**
 * Expresses a point on another scale of its dimension, exactly:
 * `"non-terminating"` when its amount has no finite decimal there (`100 °F`
 * in Celsius), `"out-of-domain"` below that scale's lowest point.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const convert: {
  <E extends Exponents>(
    scale: Scale<E>
  ): <D extends Exponents>(
    self: Point<D> & Dimension.SameAs<E, D>
  ) => Quantity.Outcome<Point<D>, "non-terminating" | "out-of-domain">
  <D extends Exponents, E extends Exponents>(
    self: Point<D>,
    scale: Scale<E> & Dimension.SameAs<D, E>
  ): Quantity.Outcome<Point<D>, "non-terminating" | "out-of-domain">
} = dual(
  2,
  (self: Point, scale: Scale): Quantity.Outcome<Point, "non-terminating" | "out-of-domain"> => {
    const offset = unchecked.convert(fromOrigin(self, scale), scale.unit)
    return typeof offset === "string" ? offset : pointIn(scale, offset)
  }
)

/**
 * Expresses a point on another scale of its dimension, rounded to `scale`
 * decimals of its degrees with `mode`: `"out-of-domain"` when the rounded
 * point is below that scale's lowest point (`-459.67 °F` to whole degrees).
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const convertRounded: {
  <E extends Exponents>(
    scale: Scale<E>,
    rounding: Quantity.Rounding
  ): <D extends Exponents>(self: Point<D> & Dimension.SameAs<E, D>) => Quantity.Outcome<Point<D>, "out-of-domain">
  <D extends Exponents, E extends Exponents>(
    self: Point<D>,
    scale: Scale<E> & Dimension.SameAs<D, E>,
    rounding: Quantity.Rounding
  ): Quantity.Outcome<Point<D>, "out-of-domain">
} = dual(
  3,
  (self: Point, scale: Scale, rounding: Quantity.Rounding): Quantity.Outcome<Point, "out-of-domain"> =>
    pointIn(scale, unchecked.convertRounded(fromOrigin(self, scale), scale.unit, rounding))
)

/**
 * Provides equivalence by the point denoted, whatever its scale.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Equivalence = (self: Point, that: Point): boolean =>
  self === that || Quantity.equals(absolute(self), absolute(that))

/**
 * Orders points by dimension, then by the point denoted.
 *
 * @stability unstable
 * @category instances
 * @since 4.2.1
 */
export const Order: order.Order<Point> = order.make((self, that) => Quantity.Order(absolute(self), absolute(that)))

/**
 * Checks whether a point is below another of its dimension, on any scales.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isLessThan: {
  <E extends Exponents>(that: Point<E>): <D extends Exponents>(self: Point<D> & Dimension.SameAs<E, D>) => boolean
  <D extends Exponents, E extends Exponents>(self: Point<D>, that: Point<E> & Dimension.SameAs<D, E>): boolean
} = dual(2, (self: Point, that: Point): boolean => Order(self, that) < 0)

/**
 * Checks whether a point is above another of its dimension, on any scales.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.1
 */
export const isGreaterThan: {
  <E extends Exponents>(that: Point<E>): <D extends Exponents>(self: Point<D> & Dimension.SameAs<E, D>) => boolean
  <D extends Exponents, E extends Exponents>(self: Point<D>, that: Point<E> & Dimension.SameAs<D, E>): boolean
} = dual(2, (self: Point, that: Point): boolean => Order(self, that) > 0)

/**
 * Formats a point as its amount and its scale's symbol (`20 °C`); a point
 * whose amount has no finite decimal on its scale is written as the scale's
 * zero plus its offset, in the offset's unit, so nothing is rounded.
 *
 * @stability unstable
 * @category converting
 * @since 4.2.1
 */
export const format = (self: Point): string => {
  const value = amount(self)
  return typeof value !== "string"
    ? `${BigDecimal.format(value)} ${self.scale.symbol}`
    : `0 ${self.scale.symbol} + ${Quantity.format(self.offset)}`
}
