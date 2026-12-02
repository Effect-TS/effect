import type { Native } from "@effect/ui-native"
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
    expect(h.view.prop).type.toBeCallableWith("acceptsFirstMouse", true)
    expect(h.view.prop).type.toBeCallableWith("mouseDownCanMoveWindow", true)
    expect(h.view.prop).type.toBeCallableWith("tooltip", "Save")
    expect(h.view.prop).type.toBeCallableWith("allowsVibrancy", true)
    expect(h.view.prop).type.toBeCallableWith("enableFocusRing", false)
    expect(h.view.prop).type.not.toBeCallableWith("tooltip", 123)
    expect(h.view.prop).type.not.toBeCallableWith("acceptsFirstMouse", "yes")
    expect(h.scroll.prop).type.toBeCallableWith(
      "showsHorizontalScrollIndicator",
      false
    )
    expect(h.scroll.prop).type.toBeCallableWith(
      "showsVerticalScrollIndicator",
      true
    )
    expect(h.scroll.prop).type.toBeCallableWith("scrollEnabled", false)
    expect(h.scroll.prop).type.toBeCallableWith("bounces", false)
    expect(h.scroll.prop).type.toBeCallableWith("alwaysBounceHorizontal", true)
    expect(h.scroll.prop).type.toBeCallableWith("alwaysBounceVertical", false)
    expect(h.scroll.prop).type.toBeCallableWith("pagingEnabled", true)
    expect(h.scroll.prop).type.toBeCallableWith("contentInset", { top: 8 })
    expect(h.scroll.prop).type.toBeCallableWith("scrollIndicatorInsets", {
      bottom: 4
    })
    expect(h.scroll.prop).type.toBeCallableWith("indicatorStyle", "white")
    expect(h.scroll.prop).type.toBeCallableWith("snapToInterval", 100)
    expect(h.scroll.prop).type.toBeCallableWith("snapToOffsets", [0, 100])
    expect(h.scroll.prop).type.toBeCallableWith("snapToStart", false)
    expect(h.scroll.prop).type.toBeCallableWith("snapToEnd", true)
    expect(h.scroll.prop).type.toBeCallableWith("snapToAlignment", "center")
    expect(h.scroll.prop).type.toBeCallableWith("overScrollMode", "never")
    expect(h.scroll.prop).type.toBeCallableWith("nestedScrollEnabled", true)
    expect(h.scroll.prop).type.toBeCallableWith("persistentScrollbar", true)
    expect(h.scroll.props).type.toBeCallableWith({} as Native.ScrollProps)
    expect(h.scroll.prop).type.not.toBeCallableWith(
      "showsHorizontalScrollIndicator",
      "no"
    )
    expect(h.scroll.prop).type.not.toBeCallableWith("indicatorStyle", "blue")
    expect(h.scroll.prop).type.not.toBeCallableWith(
      "overScrollMode",
      "sometimes"
    )
    expect(h.scroll.prop).type.not.toBeCallableWith("snapToAlignment", "left")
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
