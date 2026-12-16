import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { NavigationMenu } from "effect/ui/kit"
import { Story } from "effect/ui/testing"

const h = View.makeHelper<never, {}, Html.Elements>({}, Html)

const model = {
  touched: false,
  away: true,
  request: null,
  reason: null,
  patient: false,
  restoreFocus: false,
  value: null,
  mounted: false,
  started: false,
  transition: null,
  placement: null
}

const partsFor = (value: string | null) => Story.parts(NavigationMenu, { model, props: { value } })

describe("NavigationMenu", () => {
  it("the trigger keeps the consumer's attributes, but its own win, present or absent", () => {
    const consumer = h.button.class("trigger").attr("aria-label", "Products")
      .attr("type", "submit").attr("aria-expanded" as string, "mixed")
      .attr("aria-controls", "elsewhere").attr("aria-disabled", "true")
      .attr("data-popup-open", "").attr("data-disabled", "")
      .attr("data-navigation-menu-trigger", "x")
    const closed = View.build(
      partsFor(null).trigger({ element: consumer, value: "products" }),
      []
    ).attrs
    const scope = closed["data-navigation-item"]
    Assert.isString(scope)
    Assert.equals(closed, {
      class: "trigger",
      "aria-label": "Products",
      "aria-controls": "elsewhere",
      type: "button",
      "aria-expanded": "false",
      "data-navigation-item": scope,
      "data-navigation-menu-trigger": "products"
    })
    const parts = partsFor("products")
    const built = View.build(
      parts.trigger({ element: consumer, value: "products", disabled: true }),
      []
    )
    const open = built.attrs
    Assert.strictEquals(open["aria-expanded"], "true")
    Assert.strictEquals(
      open["aria-controls"],
      `elsewhere ${View.build(parts.popup(h.div), []).attrs.id}`
    )
    Assert.strictEquals(open["data-popup-open"], "")
    Assert.strictEquals(open["data-disabled"], "")
    Assert.strictEquals(open.disabled, "")
    Assert.isUndefined(open["aria-disabled"])
  })

  it("panel links are plain links, and the portal draws nothing while no panel shows", () => {
    const parts = partsFor(null)
    const link = View.build(
      parts.link({
        element: h.a.attr("href", "/ui").attr("role", "menuitem"),
        active: true,
        closeOnClick: true
      }),
      []
    ).attrs
    Assert.strictEquals(link["aria-current"], "page")
    Assert.strictEquals(link.role, "menuitem")
    Assert.isUndefined(parts.portal(h.div))
    Assert.defined(partsFor("products").portal(h.div))
  })
})
