import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import type { Component } from "effect/ui"
import { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Checkbox, type CheckboxProps } from "effect/ui/kit"
import { Locator, Scene, Story } from "effect/ui/testing"

// The least markup the parts need: a labelled root with an indicator. The
// form field comes with the root.
const standIn = {
  elements: Html,
  view: (
    checkbox: Component.Headless.Parts<typeof Checkbox>,
    h: View.Helper<never, CheckboxProps> & View.Tags<Html.Elements, never>
  ) =>
    h.label(
      checkbox.root(h.button).children(checkbox.indicator(h.span)),
      "Accept the terms"
    )
}

const root = Locator.attr("role", "checkbox")
const indicator = Locator.inside(root, Locator.tag("span"))
const h = View.makeHelper<never, {}, Html.Elements>({}, Html)

const parts = (props: CheckboxProps) => Story.parts(Checkbox, { model: {}, props })

describe("Checkbox", () => {
  it.effect("a click asks for the other value, and the root and indicator show the value they were given", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Checkbox, { checked: false }, standIn)
      scene.fire(root, "click")
        .emitted({ _tag: "Toggled", checked: true })
      // Nothing changes until the consumer passes the new value back.
      Assert.strictEquals(scene.get(root).attrs?.["aria-checked"], "false")
      scene.props({ checked: true })
      Assert.strictEquals(scene.get(root).attrs?.["aria-checked"], "true")
      Assert.strictEquals(scene.get(root).attrs?.["data-checked"], "")
      Assert.strictEquals(scene.get(indicator).attrs?.["data-checked"], "")
      Assert.isUndefined(scene.get(indicator).attrs?.["data-unchecked"])
      scene.fire(root, "click")
        .emitted({ _tag: "Toggled", checked: false })
    }))

  it.effect("an indeterminate checkbox is mixed, neither checked nor unchecked, and a click asks for the other value", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Checkbox, {
        checked: true,
        indeterminate: true
      }, standIn)
      Assert.strictEquals(scene.get(root).attrs?.["aria-checked"], "mixed")
      Assert.isUndefined(scene.get(root).attrs?.["data-checked"])
      const attrs = scene.get(indicator).attrs
      Assert.strictEquals(attrs?.["data-indeterminate"], "")
      Assert.isUndefined(attrs?.["data-checked"])
      Assert.isUndefined(attrs?.["data-unchecked"])
      scene.fire(root, "click")
        .emitted({ _tag: "Toggled", checked: false })
    }))

  it.effect("a disabled or read-only checkbox ignores clicks, and only a disabled one leaves the tab order", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(
        Checkbox,
        { checked: false, disabled: true },
        standIn
      )
      Assert.strictEquals(scene.get(indicator).attrs?.["data-disabled"], "")
      scene.fire(root, "click")
        .props({ checked: false, readOnly: true, required: true })
      const attrs = scene.get(root).attrs
      Assert.isUndefined(attrs?.disabled)
      Assert.strictEquals(attrs?.["aria-readonly"], "true")
      Assert.strictEquals(attrs?.["data-readonly"], "")
      Assert.strictEquals(attrs?.["aria-required"], "true")
      Assert.strictEquals(attrs?.["data-required"], "")
      const indicatorAttrs = scene.get(indicator).attrs
      Assert.isUndefined(indicatorAttrs?.["data-disabled"])
      Assert.strictEquals(indicatorAttrs?.["data-readonly"], "")
      Assert.strictEquals(indicatorAttrs?.["data-required"], "")
      scene.fire(root, "click")
      Assert.equals(scene.current.emitted, [])
    }))

  it.effect("Enter is cancelled, so it doesn't toggle the button, and other keys are left alone", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Checkbox, { checked: false }, standIn)
      scene.fire(root, "keydown", { key: "Enter" })
        .expectDefaultPrevented()
      Assert.equals(scene.current.emitted, [])
      scene.fire(root, "keydown", { key: " " })
        .expectIgnored()
        .expectDefaultPrevented(false)
    }))

  it("the root takes only a native button, which toggles on Space by itself", () => {
    const checkbox = parts({ checked: false })
    Assert.strictEquals(View.build(checkbox.root(h.button), []).tag, "button")
    Assert.match(
      Assert.throws(() => checkbox.root(h.span as any), Error).message,
      /a part for <button> was given <span>/
    )
  })

  it("the root keeps the consumer's attributes, but the checkbox's own win, present or absent", () => {
    const element = h.button
      .class("checkbox")
      .attrs({
        "aria-label": "Terms",
        type: "submit",
        role: "switch",
        "aria-checked": "true",
        "aria-readonly": "true",
        "aria-disabled": "true",
        "aria-required": "true",
        "data-checked": "",
        "data-indeterminate": "",
        "data-disabled": "",
        "data-readonly": "",
        "data-required": ""
      })

    // An enabled, optional, unchecked checkbox removes every state attribute
    // the consumer set, as it doesn't report those states.
    Assert.equals(
      View.build(parts({ checked: false }).root(element.disabled(true)), [])
        .attrs,
      {
        class: "checkbox",
        "aria-label": "Terms",
        type: "button",
        role: "checkbox",
        "aria-checked": "false",
        "data-unchecked": ""
      }
    )
    // The indicator drops a state the checkbox doesn't have.
    const indicator = parts({ checked: false }).indicator(
      h.span.class("tick")
        .attrs({
          "data-checked": "",
          "data-indeterminate": "",
          "data-disabled": "",
          "data-readonly": "",
          "data-required": ""
        })
    )
    Assert.equals(View.build(indicator, []).attrs, {
      class: "tick",
      "aria-hidden": "true",
      "data-unchecked": ""
    })
    // A disabled, indeterminate checkbox keeps its own `disabled` over the
    // consumer's removal, and removes the consumer's `data-unchecked`.
    const disabled = parts({
      checked: false,
      indeterminate: true,
      disabled: true
    }).root(
      element.attr("data-unchecked", "").disabled(false)
    )
    Assert.equals(View.build(disabled, []).attrs, {
      class: "checkbox",
      "aria-label": "Terms",
      type: "button",
      role: "checkbox",
      "aria-checked": "mixed",
      disabled: "",
      "data-indeterminate": "",
      "data-disabled": ""
    })
  })

  it("the root draws the form field before the children chained on it: value when ticked, and uncheckedValue or nothing when not", () => {
    const field = (props: CheckboxProps) => {
      const button = View.build(
        parts(props).root(h.button).children("label"),
        []
      )
      const first = button.children[0]!
      if (first._tag !== "Element") return null
      Assert.strictEquals(first.tag, "input")
      Assert.strictEquals(first.attrs.type, "hidden")
      Assert.strictEquals(first.attrs.name, "terms")
      Assert.equals(button.children.slice(1), [{
        _tag: "Text",
        text: "label"
      }])
      return first.attrs.value
    }
    Assert.strictEquals(
      field({ checked: true, name: "terms", value: "yes" }),
      "yes"
    )
    Assert.isNull(field({ checked: false, name: "terms" }))
    Assert.strictEquals(
      field({ checked: false, name: "terms", uncheckedValue: "no" }),
      "no"
    )
    // An indeterminate checkbox submits its `checked` value.
    Assert.strictEquals(
      field({ checked: true, indeterminate: true, name: "terms" }),
      "on"
    )
    // A disabled field submits nothing, and a checkbox without a name has none.
    Assert.isNull(field({ checked: true, name: "terms", disabled: true }))
    Assert.isNull(field({ checked: true }))
    // A root with no children of its own still carries the field.
    const bare = View.build(
      parts({ checked: true, name: "terms" }).root(h.button),
      []
    )
    Assert.equals(
      bare.children.map((child) => child._tag === "Element" ? child.tag : child._tag),
      ["input"]
    )
  })
})
