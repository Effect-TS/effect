import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Scale, Shape } from "effect/ui/charts"
import { BrowserHost, Html } from "effect/ui/html"

// A bar chart with a value axis, and a smoothed line with an area, drawn from
// the same values. Only the Scale and Shape functions called here belong in
// the bundle.
const Message = UiSchema.TaggedEnum({ Added: {} })

const box = { viewBox: "0 0 480 240" }

const Chart = Html.component({
  name: "Chart",
  model: Schema.Array(Schema.Number),
  message: Message
}).make({
  init: () => [12, 30, 21, 45],
  update: ($) => [...$.model, $.model.length * 17 % 50],
  view: (h, values) => {
    const domain = Scale.nice([0, Scale.extent(values)[1]])
    const y = Scale.linear(domain, [220, 10])
    const x = Scale.band(values.length, [40, 480])
    const points = values.map((value, i) => ({ x: x(i) + x.width / 2, y: y(value) }))
    return h.div.children(
      h.svg.attrs(box).children(
        Scale.ticks(domain).map((tick) =>
          h.svgText.key(String(tick)).attrs({ x: "32", y: String(y(tick)), "text-anchor": "end" })
            .children(String(tick))
        ),
        values.map((value, i) =>
          h.rect.attrs({
            x: String(x(i)),
            y: String(y(value)),
            width: String(x.width),
            height: String(y(0) - y(value))
          })
        )
      ),
      h.svg.attrs(box).children(
        h.path.attrs({ d: Shape.area(points, y(0), Shape.monotone), "fill-opacity": "0.2" }),
        h.path.attrs({ d: Shape.monotone(points), fill: "none", stroke: "currentColor" })
      ),
      h.button.on("click", Message.Added()).children("Add")
    )
  }
})

Layer.launch(BrowserHost.mount(Chart, {}, document.getElementById("app")!))
  .pipe(Effect.runFork)
