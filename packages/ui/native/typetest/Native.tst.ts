import { Native } from "@effect/ui-native"
import { Animation, Css } from "@effect/ui-native/kit"
import type * as Option from "effect/Option"
import { describe, expect, it } from "tstyche"

declare const h: Native.H<never>

describe("Native.Element", () => {
  it("checks the value of a known prop and takes any value for others", () => {
    expect(h.view.prop).type.toBeCallableWith("role", "button")
    expect(h.view.prop).type.not.toBeCallableWith("role", "pushbutton")
    expect(h.view.prop).type.not.toBeCallableWith("accessible", "yes")
    expect(h.text.prop).type.toBeCallableWith("numberOfLines", 2)
    expect(h.text.prop).type.not.toBeCallableWith("numberOfLines", "2")
    expect(h.input.prop).type.toBeCallableWith("placeholderTextColor", "#999")
    expect(h.input.prop).type.toBeCallableWith("multiline", true)
    expect(h.input.prop).type.toBeCallableWith(
      "keyboardType",
      "ascii-capable-number-pad"
    )
    expect(h.input.prop).type.not.toBeCallableWith("multiline", 123)
    expect(h.view.prop).type.toBeCallableWith(
      "keyboardShouldPersistTaps",
      "handled"
    )
    expect(h.view.props).type.toBeCallableWith({ role: "button", custom: 1 })
    expect(h.view.props).type.toBeCallableWith({} as Native.ViewProps)
    expect(h.view.props).type.not.toBeCallableWith({ role: "pushbutton" })
    expect(h.view.prop).type.toBeCallableWith("tooltip", "Save")
    expect(h.view.prop).type.not.toBeCallableWith("tooltip", 123)
    expect(h.scroll.prop).type.toBeCallableWith(
      "showsHorizontalScrollIndicator",
      false
    )
    expect(h.scroll.prop).type.not.toBeCallableWith(
      "showsHorizontalScrollIndicator",
      "no"
    )
    expect(h.scroll.prop).type.toBeCallableWith("indicatorStyle", "white")
    expect(h.scroll.prop).type.not.toBeCallableWith("indicatorStyle", "blue")
    expect(h.scroll.prop).type.toBeCallableWith("tooltip", "List")
    expect(h.scroll.props).type.toBeCallableWith({} as Native.ScrollProps)
  })

  it("takes only processed colours inside style values", () => {
    expect(h.view.style).type.not.toBeCallableWith({
      boxShadow: [{ offsetX: 0, offsetY: 2, color: "red" }]
    })
    expect(Css.color("red")).type.toBe<Option.Option<Native.ProcessedColor>>()
    expect(h.view.style).type.toBeCallableWith({
      boxShadow: [{
        offsetX: 0,
        offsetY: 2,
        color: Css.color("red").valueOrUndefined
      }]
    })
    expect(h.view.style).type.not.toBeCallableWith({
      backgroundColor: Css.color("red").valueOrUndefined
    })
    expect(h.view.style).type.not.toBeCallableWith({
      transform: "rotate(45deg)"
    })
    expect(h.view.style).type.toBeCallableWith({
      transform: Css.transform("rotate(45deg)")
    })
  })

  it("pipes a root's builder, keeping its class", () => {
    expect(h.scroll.pipe(Animation.stickyHeaders([0]))).type.toBe<
      Native.ScrollElement<never, never, Native.ScrollEvents, "scroll">
    >()
    expect(h.view.pipe).type.not.toBeCallableWith(Animation.stickyHeaders([0]))
  })
})

describe("Native.hostedView", () => {
  const Checkbox = Native.hostedView<
    { readonly checked: boolean },
    { readonly change: { readonly checked: boolean } }
  >("AppCheckbox")

  it("types the registered view's props and events beside a view's", () => {
    expect(Checkbox(h).prop).type.toBeCallableWith("checked", true)
    expect(Checkbox(h).prop).type.not.toBeCallableWith("checked", "yes")
    expect(Checkbox(h).prop).type.toBeCallableWith("tooltip", "Done")
    expect(Checkbox(h).on).type.toBeCallableWith(
      "change",
      (event: { readonly checked: boolean }) => (event.checked ? undefined : undefined)
    )
    expect(Checkbox(h).on).type.toBeCallableWith("layout", () => undefined)
    expect(Checkbox(h).on).type.not.toBeCallableWith("toggle", () => undefined)
  })

  it("rejects events named like a view's or a reserved gesture", () => {
    expect(Native.hostedView).type.toBeInstantiableWith<[{}, { readonly change: {} }]>()
    expect(Native.hostedView).type.not.toBeInstantiableWith<[{}, { readonly press: {} }]>()
    expect(Native.hostedView).type.not.toBeInstantiableWith<[{}, { readonly pan: {} }]>()
    expect(Native.hostedView).type.not.toBeInstantiableWith<[{}, { readonly layout: {} }]>()
  })
})
