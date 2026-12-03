/**
 * SVG path data for lines, areas and pie slices, built from points that a
 * `Scale` has already placed.
 *
 * Everything here is a plain function from numbers to a string for the `d`
 * attribute of a `path`. It reads no DOM and imports nothing from the rest
 * of `effect/ui`, so the paths can be rendered on the server. Each function
 * is its own export, so a chart bundles only the ones it calls.
 *
 * Coordinates are rounded to two decimals, which keeps paths short. That is
 * finer than a pixel when the viewBox is measured in pixels, as a chart's
 * usually is, however large. Draw in a viewBox at least a few hundred units
 * across, not in units of 0 to 1.
 *
 * **Example** (Drawing a smoothed line with an area)
 *
 * ```ts
 * import { Scale, Shape } from "effect/ui/charts"
 *
 * const values = [3, 41, 17, 28]
 * const x = Scale.linear([0, values.length - 1], [0, 480])
 * const y = Scale.linear(Scale.nice([0, Scale.extent(values)[1]]), [240, 0])
 * const points = values.map((value, i) => ({ x: x(i), y: y(value) }))
 *
 * const line = Shape.monotone(points)
 * const area = Shape.area(points, y(0), Shape.monotone)
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */

/**
 * A position in the drawing's coordinates.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Point {
  readonly x: number
  readonly y: number
}

/**
 * Path data through a list of points, such as `line` or `monotone`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Curve = (points: ReadonlyArray<Point>) => string

const round = (value: number) => Math.round(value * 100) / 100
const xy = (x: number, y: number) => round(x) + "," + round(y)
// A point that is missing, or has a coordinate that isn't finite, is a gap.
const defined = (point: Point | undefined) => point !== undefined && isFinite(point.x) && isFinite(point.y)

// Calls `draw` for each run of indices where `has` holds, so an index
// without a value leaves a gap.
const runs = (length: number, has: (i: number) => boolean, draw: (from: number, to: number) => string) => {
  let d = ""
  let from = 0
  for (let i = 0; i <= length; i++) {
    if (i === length || !has(i)) {
      if (i > from) d += draw(from, i)
      from = i + 1
    }
  }
  return d
}

const curve = (draw: (points: ReadonlyArray<Point>, from: number, to: number) => string): Curve => (points) =>
  runs(points.length, (i) => defined(points[i]), (from, to) => draw(points, from, to))

const straight = (points: ReadonlyArray<Point>, from: number, to: number) => {
  let d = ""
  for (let i = from; i < to; i++) {
    d += (i === from ? "M" : "L") + xy(points[i]!.x, points[i]!.y)
  }
  return d
}

/**
 * Returns path data for straight segments through `points`, in order.
 *
 * **Gotchas**
 *
 * - A point with an `x` or `y` that is `NaN` or infinite breaks the line
 *   in two. Map a missing value to `NaN` to leave a gap for it.
 *
 * @see {@link monotone}
 * @see {@link area}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const line: Curve = curve(straight)

/**
 * Returns path data for a smooth curve through `points` that never
 * overshoots them.
 *
 * **When to use**
 *
 * Use when drawing a smoothed line over points sorted by `x`. Between two
 * points the curve only rises or only falls, so a peak in the curve is a
 * peak in the data, and the curve never dips below a zero baseline that the
 * data stays above.
 *
 * **Gotchas**
 *
 * - A point with an `x` or `y` that is `NaN` or infinite breaks the
 *   curve in two, as in `line`.
 *
 * @see {@link line}
 * @see {@link area}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const monotone: Curve = curve((points, from, to) => {
  if (to - from < 3) return straight(points, from, to)
  const slope = (i: number) => (points[i + 1]!.y - points[i]!.y) / (points[i + 1]!.x - points[i]!.x || 1)
  let d = "M" + xy(points[from]!.x, points[from]!.y)
  let a = slope(from)
  let t0 = a
  for (let i = from; i < to - 1; i++) {
    const p = points[i]!
    const q = points[i + 1]!
    // The tangent at each point is the harmonic mean of the slopes on either
    // side, flat at a peak or a trough, and the one slope at either end.
    // This keeps every segment within its two points.
    const last = i + 2 === to
    const b = last ? a : slope(i + 1)
    const t1 = last ? a : a * b > 0 ? 2 * a * b / (a + b) : 0
    const dx = (q.x - p.x) / 3
    d += "C" + xy(p.x + dx, p.y + dx * t0) + " " + xy(q.x - dx, q.y - dx * t1) + " " + xy(q.x, q.y)
    t0 = t1
    a = b
  }
  return d
})

/**
 * Returns path data for the region between a curve through `points` and a
 * baseline, closed.
 *
 * **Details**
 *
 * The baseline is a fixed `y`, such as `y(0)`, or a second list of points
 * matched to `points` by index, such as the top of the series below in a
 * stacked area chart. Both edges are drawn with `curve`, which defaults to
 * `line`.
 *
 * **Gotchas**
 *
 * - A point that is missing on either edge splits the area, with each part
 *   closed on its own. A baseline list shorter than `points` is missing the
 *   rest, and a baseline that is `NaN` or infinite draws nothing.
 *
 * @see {@link line}
 * @see {@link monotone}
 * @see {@link stack}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const area = (
  points: ReadonlyArray<Point>,
  baseline: number | ReadonlyArray<Point>,
  curve: Curve = line
): string =>
  runs(
    points.length,
    (i) => defined(points[i]) && (typeof baseline === "number" ? isFinite(baseline) : defined(baseline[i])),
    (from, to) => {
      const top = points.slice(from, to)
      // The bottom edge runs backwards, and its `M` becomes an `L` to join it
      // to the end of the top edge.
      return curve(top) + "L" + (typeof baseline === "number"
        ? xy(top[to - from - 1]!.x, baseline) + "L" + xy(top[0]!.x, baseline)
        : curve(baseline.slice(from, to).reverse()).slice(1)) +
        "Z"
    }
  )

const TAU = 2 * Math.PI

/**
 * Options for `arc`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ArcOptions {
  /** The centre's `x`. */
  readonly x: number
  /** The centre's `y`. */
  readonly y: number
  /** The outer radius. */
  readonly outer: number
  /** The inner radius, for a donut. */
  readonly inner?: number | undefined
  /** The start angle, in radians clockwise from 12 o'clock. */
  readonly start: number
  /** The end angle, in radians clockwise from 12 o'clock. */
  readonly end: number
}

/**
 * Returns path data for a slice of a pie, or of a donut when `inner` is
 * given.
 *
 * **When to use**
 *
 * Use with the angles from `pie`: `arc({ x, y, outer, ...slice })`.
 *
 * **Gotchas**
 *
 * - A slice whose end isn't past its start is an empty string.
 * - A full turn draws a whole circle, or a ring, with no seam.
 *
 * @see {@link pie}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const arc = (options: ArcOptions): string => {
  const { inner = 0, outer, start, x, y } = options
  const end = Math.min(options.end, start + TAU)
  if (!(end > start)) return ""
  const at = (radius: number, angle: number) => xy(x + radius * Math.sin(angle), y - radius * Math.cos(angle))
  // Clockwise along the outer edge, back along the inner one. Arcs longer
  // than half a turn are drawn in two halves, so a full turn doesn't start
  // and end on the same point, which SVG would skip.
  const sweep = (radius: number, clockwise: 0 | 1) => {
    const segment = (angle: number) => "A" + xy(radius, radius) + " 0 0 " + clockwise + " " + at(radius, angle)
    return (end - start > Math.PI ? segment((start + end) / 2) : "") + segment(clockwise ? end : start)
  }
  const full = end - start > TAU - 1e-9
  return "M" + at(outer, start) + sweep(outer, 1) +
    (inner > 0 ? (full ? "ZM" : "L") + at(inner, end) + sweep(inner, 0) : full ? "" : "L" + xy(x, y)) + "Z"
}

/**
 * Angles of one slice of a pie, in radians clockwise from 12 o'clock.
 *
 * @see {@link pie}
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Slice {
  readonly start: number
  readonly end: number
}

/**
 * Splits a full turn into one slice per value, each in proportion to its
 * value, in the order given.
 *
 * **Gotchas**
 *
 * - A value that is negative, zero, `NaN` or infinite gets an empty slice,
 *   so the slices still match the values by index.
 * - With no positive values, every slice is empty.
 *
 * @see {@link arc}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const pie = (values: ReadonlyArray<number>): ReadonlyArray<Slice> => {
  const weight = (value: number) => value > 0 && value < Infinity ? value * scale : 0
  let scale = 2
  let total = Infinity
  // Halving every weight until the total is finite keeps their ratios.
  while (total === Infinity) {
    scale /= 2
    total = 0
    for (const value of values) total += weight(value)
  }
  let sum = 0
  // Dividing the running sum, so the last slice ends at exactly a full turn.
  const angle = () => sum / (total || 1) * TAU
  return values.map((value) => {
    const start = angle()
    sum += weight(value)
    return { start, end: angle() }
  })
}

/**
 * Stacks series on top of each other, returning the `[low, high]` span of
 * every value: one list per series, one span per index.
 *
 * **When to use**
 *
 * Use when drawing stacked bars, each from `low` to `high`, or stacked areas,
 * with the `high` points as an `area` and the `low` points as its baseline.
 *
 * **Details**
 *
 * Positive values stack upwards from zero and negative values downwards, so a
 * negative value never overlaps a positive one. At each index the highest
 * `high` is the sum of the positive values, and the lowest `low` the sum of
 * the negative ones. A missing or `NaN` value is an empty span.
 *
 * @see {@link area}
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const stack = (
  series: ReadonlyArray<ReadonlyArray<number>>
): ReadonlyArray<ReadonlyArray<readonly [low: number, high: number]>> => {
  const up: Array<number> = []
  const down: Array<number> = []
  return series.map((values) =>
    values.map((value, i) => {
      const tops = value < 0 ? down : up
      const from = tops[i] ?? 0
      const to = tops[i] = from + (value || 0)
      return value < 0 ? [to, from] as const : [from, to] as const
    })
  )
}
