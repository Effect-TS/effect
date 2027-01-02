/**
 * Scales map data values to positions and choose axis ticks.
 *
 * These functions have no UI dependencies and can run on the server.
 *
 * A value axis usually takes four steps: find the data's `extent`, widen it
 * to round values with `nice`, map it onto the plot with `linear`, and
 * label it with `ticks`. A category axis uses `band` instead.
 *
 * **Example** (Laying out a value axis)
 *
 * ```ts
 * import { Scale } from "effect/ui/charts"
 *
 * const samples = [3, 41, 17, 28]
 * const domain = Scale.nice([0, Scale.extent(samples)[1]])
 * const y = Scale.linear(domain, [240, 0])
 * const labels = Scale.ticks(domain).map((tick) => ({ tick, y: y(tick) }))
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */

/**
 * A pair of numbers that bounds a domain or a range.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Interval = readonly [number, number]

/**
 * A linear scale, called with a domain value to get its position in the
 * range.
 *
 * @see {@link linear}
 * @see {@link invert}
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Linear {
  (value: number): number
  readonly domain: Interval
  readonly range: Interval
}

// Excludes subnormals, whose precision decreases toward zero.
const normal = (value: number) => Math.abs(value) >= 2 ** -1022 && Math.abs(value) < Infinity

/**
 * Creates a scale that maps `domain` onto `range` along a straight line.
 *
 * **When to use**
 *
 * Use when laying out a value axis. Give the range high to low, such as
 * `[height, 0]`, so larger values sit higher up the screen.
 *
 * **Gotchas**
 *
 * - Values outside the domain map outside the range. Nothing is clamped.
 * - A domain of zero width, such as a series whose values are all the same,
 *   maps every finite value to the middle of the range. `NaN` and infinite
 *   values still map to `NaN`.
 *
 * @see {@link invert}
 * @see {@link nice}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const linear = (domain: Interval, range: Interval): Linear => {
  const [d0, d1] = domain
  const [r0, r1] = range
  // Halving prevents overflow when subtracting finite endpoints.
  const half = isFinite(d1 - d0) ? 1 : 0.5
  const double = isFinite(r1 - r0) ? 1 : 2
  let start = r0 / double
  let end = r1 / double
  let width = d1 * half - d0 * half
  if (!width) {
    end = start += (end - start) / 2
    width = 1
  }
  const span = end - start
  return Object.assign((value: number) => {
    // Measuring from the nearer endpoint preserves small distances to it.
    const near = Math.abs(value - d0) <= Math.abs(value - d1)
    const from = near ? d0 : d1
    let scale = half
    let distance = value * scale - from * scale
    // Extrapolation can overflow the distance even when the domain width is finite.
    if (!isFinite(distance)) distance = value * (scale /= 2) - from * scale
    // Choose an operation order that avoids overflow and subnormal precision loss.
    // Equal spans need no multiplication or division.
    const product = distance * span
    const fraction = distance / width
    const shift = span === width
      ? distance
      : !distance || !span || normal(product)
      ? product / width
      : normal(fraction)
      ? fraction * span
      : distance * (span / width)
    return ((near ? start : end) + shift * (half / scale)) * double
  }, { domain, range })
}

/**
 * Maps a range position back to a domain value, subject to floating-point
 * rounding.
 *
 * **When to use**
 *
 * Use to turn a pointer position back into a data value, for a crosshair or a
 * brush.
 *
 * @see {@link linear}
 * @see {@link nearest}
 *
 * @stability unstable
 * @category combinators
 * @since 4.3.0
 */
export const invert = (scale: Linear, position: number): number => linear(scale.range, scale.domain)(position)

/**
 * Returns the smallest and largest finite values, read with `f` when it is
 * given.
 *
 * **Gotchas**
 *
 * - `NaN` and infinite values are skipped, so a missing datum doesn't
 *   stretch the axis.
 * - A list with no finite values gives `[0, 0]`.
 *
 * @see {@link nice}
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const extent: {
  (values: ReadonlyArray<number>): Interval
  <A>(items: ReadonlyArray<A>, f: (item: A, index: number) => number): Interval
} = <A>(items: ReadonlyArray<A>, f: (item: A, index: number) => number = Number): Interval => {
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < items.length; i++) {
    const value = f(items[i]!, i)
    if (isFinite(value)) {
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  return min > max ? [0, 0] : [min, max]
}

// Returns tick values by index and snaps values to indices in either direction.
// Reciprocal steps below 1 give 3 / 10 = 0.3 instead of 3 * 0.1 = 0.30000000000000004.
const grid = (min: number, max: number, count: number) => {
  const parts = Math.max(1, count)
  // Divide before subtracting if the domain width overflows.
  const part = isFinite(max - min) ? (max - min) / parts : max / parts - min / parts
  // Keep indices below 2 ** 53 so incrementing advances them. Bound the step
  // away from zero and infinity, including for subnormal domains.
  const raw = Math.min(1e308, Math.max(part, Math.max(-min, max) * 2 ** -52, Number.MIN_VALUE))
  const log = Math.log10(raw)
  const power = Math.floor(log)
  const error = 10 ** (log - power)
  const factor = error >= 7.07 ? 10 : error >= 3.16 ? 5 : error >= 1.41 ? 2 : 1
  // Scale tiny steps to keep their reciprocals finite, and parse decimal
  // exponents so large powers stay exact across JS engines.
  const shift = power < -308 ? 300 : 0
  const scale = shift ? 1e300 : 1
  const inverse = power < 0 ? +("1e" + (-power - shift)) / factor : 0
  const step = +(factor + "e" + power)
  const at = (index: number) => inverse ? index / inverse / scale : index * step
  // Rounding first, then up to two steps, absorbs the error in `value / step`.
  const snap = (value: number, up: boolean) => {
    let index = Math.round(inverse ? value * inverse * scale : value / step)
    for (let i = 2; i-- && (up ? at(index) < value : at(index) > value);) index += up ? 1 : -1
    return index
  }
  return [at, snap] as const
}

/**
 * Returns round, evenly spaced values inside `domain`, about `count` of
 * them, in ascending order.
 *
 * **Details**
 *
 * The spacing is 1, 2 or 5 times a power of ten, with an approximate count.
 * Use `nice` to align the domain ends with ticks; see its boundary exceptions.
 *
 * **Gotchas**
 *
 * - A domain of zero width gives its one value.
 * - A domain with `NaN` or an infinite end gives no ticks.
 *
 * @see {@link nice}
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const ticks = (domain: Interval, count = 5): ReadonlyArray<number> => {
  const min = Math.min(domain[0], domain[1])
  const max = Math.max(domain[0], domain[1])
  if (!isFinite(min) || !isFinite(max)) return []
  if (min === max) return [min]
  const [at, snap] = grid(min, max, count)
  const out: Array<number> = []
  // Adjacent ticks can round to the same floating-point value.
  for (let i = snap(min, true), last = snap(max, false); i <= last; i++) {
    const tick = at(i)
    if (tick !== out[out.length - 1]) out.push(tick)
  }
  return out
}

/**
 * Widens `domain` outwards to round values, so an axis starts and ends on a
 * tick.
 *
 * **Details**
 *
 * The ends are whole multiples of the spacing `ticks` picks for the same
 * `count`. A reversed domain stays reversed.
 *
 * **Gotchas**
 *
 * - A domain of zero width, or with `NaN` or an infinite end, comes back
 *   unchanged.
 * - With `count: 1`, widens once using the input domain's spacing. For
 *   example, `[999, 1001]` becomes `[998, 1002]`. Recomputing ticks for
 *   the widened domain can change the spacing, leaving the ends off ticks.
 * - Near the largest number, an end with no finite round value beyond it
 *   stays where it is, so `[1e308, Number.MAX_VALUE]` keeps its upper end.
 *
 * @see {@link ticks}
 * @see {@link extent}
 *
 * @stability unstable
 * @category combinators
 * @since 4.3.0
 */
export const nice = (domain: Interval, count = 5): Interval => {
  const reversed = domain[1] < domain[0]
  let min = reversed ? domain[1] : domain[0]
  let max = reversed ? domain[0] : domain[1]
  if (!(max > min) || !isFinite(min) || !isFinite(max)) return domain
  // Widening can change the spacing, so repeat until the ends settle. With
  // one tick, each pass only picks a coarser spacing, so widen once.
  for (let i = count > 1 ? 10 : 1; i--;) {
    const [at, snap] = grid(min, max, count)
    const outward = (end: number, up: boolean) => {
      const tick = at(snap(end, up))
      return isFinite(tick) ? tick : end
    }
    const low = outward(min, false)
    const high = outward(max, true)
    if (low === min && high === max) break
    min = low
    max = high
  }
  return reversed ? [max, min] : [min, max]
}

/**
 * A band scale, called with a category's index to get the start of its band.
 *
 * @see {@link band}
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Band {
  (index: number): number
  /** The width of one band. */
  readonly width: number
  /**
   * The distance from the start of one band to the start of the next,
   * negative for a reversed range.
   */
  readonly step: number
}

/**
 * Splits `range` into `count` equal bands, one per category, with gaps
 * between them and at both ends.
 *
 * **When to use**
 *
 * Use when laying out a category axis, such as the bars of a bar chart. For
 * grouped bars, split each band again with `outer: 0`.
 *
 * **Details**
 *
 * `inner` is the gap between bands and `outer` the gap before the first and
 * after the last, both as a fraction of `step`. `inner` defaults to `0.2` and
 * `outer` to `inner`. The centre of band `i` is `scale(i) + scale.width / 2`.
 * A reversed range, such as `[height, 0]`, puts the first band at its high
 * end, and each band still runs from `scale(i)` to `scale(i) + scale.width`.
 *
 * @see {@link linear}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const band = (count: number, range: Interval, options?: {
  readonly inner?: number | undefined
  readonly outer?: number | undefined
}): Band => {
  const inner = options?.inner ?? 0.2
  const outer = options?.outer ?? inner
  const steps = Math.max(count, 1) - inner + 2 * outer
  // A single band with no outer padding fills the range even at inner: 1.
  const step = (range[1] - range[0]) / (steps || 1)
  const width = step * (steps ? 1 - inner : 1)
  // Reversed bands still start at their lower coordinate.
  const start = range[0] + step * outer + Math.min(0, width)
  return Object.assign((index: number) => start + step * index, {
    width: Math.abs(width),
    step
  })
}

/**
 * Returns the index of the item nearest `value`, or `-1` when there are no
 * items.
 *
 * **When to use**
 *
 * Use to find the datum under the pointer: `invert` the pointer's position,
 * then look it up in the data's x values.
 *
 * **Gotchas**
 *
 * - The items must be sorted by ascending value, as it binary searches them.
 *
 * @see {@link invert}
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const nearest: {
  (values: ArrayLike<number>, value: number): number
  <A>(items: ArrayLike<A>, value: number, f: (item: A) => number): number
} = <A>(items: ArrayLike<A>, value: number, f: (item: A) => number = Number): number => {
  const get = (index: number) => f(items[index]!)
  let low = 0
  let high = items.length - 1
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (get(middle) < value) low = middle
    else high = middle
  }
  return high < 0 ? -1 : high > low && get(high) - value < value - get(low) ? high : low
}
