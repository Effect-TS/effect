import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { UiSchema, View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Separator } from "effect/ui/kit"

const Msg = UiSchema.TaggedEnum({ Clicked: {} })
const h = View.makeHelper<typeof Msg.Type, {}, Html.Elements>({}, Html)

describe("Separator", () => {
  it("defaults to horizontal and overrides its own attributes for vertical while keeping consumer class, attributes and handlers", () => {
    Assert.equals(View.build(Separator(h), []).attrs, {
      role: "separator",
      "aria-orientation": "horizontal",
      "data-orientation": "horizontal"
    })

    const built = Separator(h, {
      props: { orientation: "vertical" },
      element: h.div
        .attrs({
          role: "group",
          "aria-orientation": "horizontal",
          "data-orientation": "horizontal"
        })
        .on("click", Msg.Clicked())
    })
      .class("rule")
      .attrs({
        "aria-label": "Section divider",
        role: "region",
        "aria-orientation": "horizontal",
        "data-orientation": "horizontal"
      })

    const node = View.build(built, [])
    Assert.equals(node.attrs, {
      class: "rule",
      "aria-label": "Section divider",
      role: "separator",
      "aria-orientation": "vertical",
      "data-orientation": "vertical"
    })
    Assert.equals(node.handlers, { click: { _tag: "Clicked" } })
  })

  it("keeps a decorative role, set before or after the call, and drops aria-orientation", () => {
    Assert.equals(
      View.build(Separator(h, { element: h.div.attr("role", "none") }), [])
        .attrs,
      { role: "none", "data-orientation": "horizontal" }
    )
    Assert.equals(
      View.build(
        Separator(h, { props: { orientation: "vertical" } }).attrs({
          role: "presentation",
          "aria-orientation": "vertical"
        }),
        []
      ).attrs,
      { role: "presentation", "data-orientation": "vertical" }
    )
  })
})
