/**
 * @title Axis charts with Scale and Shape
 *
 * A bar chart with a value axis and a smoothed line with an area, drawn with
 * `h` from `Scale` and `Shape` in `effect/ui/charts`.
 */
import { Schema } from "effect"
import { Scale, Shape } from "effect/ui/charts"
import type { Html } from "effect/ui/html"

// These charts render on the server and redraw from the Model.

// A viewBox this size keeps two-decimal path rounding small relative to the chart.
const WIDTH = 480
const HEIGHT = 240
const LEFT = 40
const BOTTOM = HEIGHT - 24
const TOP = 8

const Day = Schema.Struct({
  label: Schema.String,
  // `null` is a day with no data, such as an outage.
  signups: Schema.NullOr(Schema.Number)
})
type Day = typeof Day.Type

const compact = new Intl.NumberFormat("en", { notation: "compact" })

// `extent` skips missing days; the reversed range puts larger values higher up.
const valueScale = (days: ReadonlyArray<Day>) =>
  Scale.linear(
    Scale.nice([0, Scale.extent(days, (day) => day.signups ?? NaN)[1]]),
    [BOTTOM, TOP]
  )

const ValueAxis = <M>(h: Html.H<M>, y: Scale.Linear) =>
  Scale.ticks(y.domain).map((tick) =>
    h.g.key(String(tick)).children(
      h.line.attrs({
        x1: String(LEFT),
        x2: String(WIDTH),
        y1: String(y(tick)),
        y2: String(y(tick)),
        stroke: "currentColor",
        "stroke-opacity": "0.15"
      }),
      h.svgText.attrs({
        x: String(LEFT - 6),
        y: String(y(tick)),
        "text-anchor": "end",
        "dominant-baseline": "middle"
      }).children(compact.format(tick))
    )
  )

const SignupBars = <M>(h: Html.H<M>, days: ReadonlyArray<Day>) => {
  const y = valueScale(days)
  const x = Scale.band(days.length, [LEFT, WIDTH])
  // `role="img"` with a label reads the chart as one image.
  return h.svg.attrs({
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    role: "img",
    "aria-label": "Signups per day"
  }).children(
    ValueAxis(h, y),
    days.map((day, i) =>
      h.g.key(day.label).children(
        // A missing day keeps its place on the axis, with no bar.
        day.signups === null ? null : h.rect.attrs({
          x: String(x(i)),
          y: String(y(day.signups)),
          width: String(x.width),
          height: String(y(0) - y(day.signups)),
          fill: "currentColor"
        }),
        h.svgText.attrs({
          x: String(x(i) + x.width / 2),
          y: String(HEIGHT - 6),
          "text-anchor": "middle"
        }).children(day.label)
      )
    )
  )
}

const SignupTrend = <M>(h: Html.H<M>, days: ReadonlyArray<Day>) => {
  const y = valueScale(days)
  const x = Scale.linear([0, days.length - 1], [LEFT, WIDTH])
  // `NaN` leaves a gap for a missing day.
  const points = days.map((day, i) => ({ x: x(i), y: y(day.signups ?? NaN) }))
  return h.svg.attrs({
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    role: "img",
    "aria-label": "Signups per day, as a trend"
  }).children(
    ValueAxis(h, y),
    // `monotone` preserves the data's peaks and troughs.
    h.path.attrs({
      d: Shape.area(points, y(0), Shape.monotone),
      fill: "currentColor",
      "fill-opacity": "0.1"
    }),
    h.path.attrs({
      d: Shape.monotone(points),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2"
    })
  )
}

export const SignupsReport = <M>(h: Html.H<M>, days: ReadonlyArray<Day>) =>
  h.figure(
    SignupBars(h, days),
    SignupTrend(h, days),
    h.figcaption.children("Signups over the last week")
  )
