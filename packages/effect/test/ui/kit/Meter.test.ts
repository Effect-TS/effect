import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import type { Component } from "effect/ui"
import { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Meter, type MeterProps } from "effect/ui/kit"
import { Locator, Scene, Story } from "effect/ui/testing"

// Every part, as the docs draw them.
const standIn = {
  elements: Html,
  view: (
    meter: Component.Headless.Parts<typeof Meter>,
    h: View.Helper<never, MeterProps> & View.Tags<Html.Elements, never>
  ) =>
    meter.root(
      h.div.attrs({
        role: "progressbar",
        "aria-labelledby": "heading",
        "aria-valuemin": "9",
        "aria-valuemax": "99",
        "aria-valuenow": "99",
        "aria-valuetext": "wrong"
      })
    ).children(
      meter.label(
        h.span.class("label").attrs({ id: "custom-label", role: "heading" })
      ).children("Storage"),
      meter.value(h.span.class("value").attr("aria-hidden", "false")),
      meter.track(h.div.class("track")).children(
        meter.indicator(h.div.class("fill")).attr(
          "style",
          "background:red;width:1px"
        )
      )
    )
}

const root = Locator.attr("role", "meter")
const label = Locator.attr("class", "label")
const value = Locator.attr("class", "value")
const indicator = Locator.attr("class", "fill")
const h = View.makeHelper<never, {}, Html.Elements>({}, Html)

const parts = (props: MeterProps) => Story.parts(Meter, { model: {}, props })
const built = (element: View.ElementBuilder<never, never, any, any>) => View.build(element, [])
describe("Meter", () => {
  it.effect("the root reports the value and points at the label, and the value and indicator follow the props", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Meter, { value: 40 }, standIn)
      const attrs = scene.get(root).attrs
      Assert.strictEquals(attrs?.["aria-valuemin"], "0")
      Assert.strictEquals(attrs?.["aria-valuemax"], "100")
      Assert.strictEquals(attrs?.["aria-valuenow"], "40")
      Assert.strictEquals(attrs?.["aria-valuetext"], "40%")
      Assert.strictEquals(scene.get(label).attrs?.role, "presentation")
      const labelId = scene.get(label).attrs?.id
      Assert.isString(labelId)
      Assert.notStrictEquals(labelId, "custom-label")
      Assert.strictEquals(attrs?.["aria-labelledby"], `heading ${labelId}`)
      // NVDA needs visually hidden content after the consumer's children to read the label.
      const helper = scene.get(root).children?.at(-1)
      Assert.ok(helper)
      Assert.strictEquals(helper.attrs?.role, "presentation")
      Assert.match(helper.attrs?.style ?? "", /clip:rect\(0,0,0,0\)/)
      Assert.match(helper.attrs?.style ?? "", /user-select:none/)
      Assert.isUndefined(helper.attrs?.["aria-hidden"])
      Assert.strictEquals(Locator.textOf(helper), "x")
      Assert.strictEquals(scene.get(value).attrs?.["aria-hidden"], "true")
      Assert.strictEquals(Locator.textOf(scene.get(value)), "40%")

      const custom = built(parts({ value: 40 }).value(h.span).children("four"))
      Assert.equals(custom.children, [{ _tag: "Text", text: "four" }])

      scene.props({ value: 150, min: 50, max: 250, valueText: "150 units" })
      const next = scene.get(root).attrs
      Assert.strictEquals(next?.["aria-valuemin"], "50")
      Assert.strictEquals(next?.["aria-valuemax"], "250")
      Assert.strictEquals(next?.["aria-valuenow"], "150")
      Assert.strictEquals(next?.["aria-valuetext"], "150 units")
      Assert.strictEquals(Locator.textOf(scene.get(value)), "150 units")
      Assert.strictEquals(
        scene.get(indicator).attrs?.style,
        "background:red;width:1px;inset-inline-start:0;height:inherit;width:50%"
      )
    }))

  it("a value outside the range is clamped, NaN counts as min, and an empty range is 0%", () => {
    const at = (props: MeterProps) => {
      const meter = parts(props)
      return [
        built(meter.root(h.div)).attrs["aria-valuenow"],
        meter.percentage,
        meter.valueText
      ]
    }
    Assert.equals(at({ value: -5 }), ["0", 0, "0%"])
    Assert.equals(at({ value: Number.NaN, min: 10, max: 20 }), [
      "10",
      0,
      "0%"
    ])
    Assert.equals(at({ value: 5, min: 5, max: 5 }), ["5", 0, "0%"])
    Assert.equals(at({ value: 10, min: 5, max: 5 }), ["5", 0, "0%"])
  })
})
