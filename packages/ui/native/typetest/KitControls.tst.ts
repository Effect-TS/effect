import type { Native } from "@effect/ui-native"
import { Button, Glass, Progress, Segmented, SFSymbol, Switch, WindowDragArea } from "@effect/ui-native/kit"
import { describe, expect, it } from "tstyche"

type Msg = { readonly _tag: "Picked"; readonly index: number } | { readonly _tag: "Added" }
declare const h: Native.H<Msg>

describe("kit controls", () => {
  it("Glass takes glass props and children", () => {
    expect(Glass(h, { props: { cornerRadius: 12, tint: "#0006", material: "hudWindow" } }).children)
      .type.toBeCallableWith(h.text.children("Inbox"))
    expect(Glass).type.not.toBeCallableWith(h, { props: { material: "frosted" } })
    expect(Glass).type.not.toBeCallableWith(h, { props: { cornerRadius: "12" } })
  })

  it("SFSymbol requires a name and takes a weight and an Android fallback", () => {
    expect(SFSymbol).type.toBeCallableWith(h, {
      props: { name: "plus", size: 17, weight: "semibold", tint: "red", accessibilityLabel: "Add" },
      fallback: h.text.children("+")
    })
    expect(SFSymbol).type.not.toBeCallableWith(h, { props: { size: 17 } })
    expect(SFSymbol).type.not.toBeCallableWith(h, { props: { name: "plus", weight: "fat" } })
  })

  it("Segmented sends the picked index", () => {
    expect(Segmented).type.toBeCallableWith(h, {
      props: { segments: ["All", { label: "Done", symbol: "checkmark" }], selected: 0, size: "small" },
      onChange: ({ index }: { readonly index: number }) => ({ _tag: "Picked", index }) as const,
      onActivate: () => undefined
    })
    expect(Segmented).type.not.toBeCallableWith(h, { props: { segments: [1, 2] } })
    expect(Segmented).type.not.toBeCallableWith(h, {
      props: { segments: ["All"] },
      onChange: () => ({ _tag: "Other" }) as const
    })
  })

  it("Button sends activate, not press", () => {
    expect(Button).type.toBeCallableWith(h, {
      props: { symbol: "plus", label: "New", bezel: "plain", size: "large" },
      onActivate: { _tag: "Added" } as const
    })
    expect(Button).type.not.toBeCallableWith(h, { props: { bezel: "glossy" } })
    expect(Button).type.not.toBeCallableWith(h, { props: {}, onPress: { _tag: "Added" } as const })
  })

  it("Progress takes a value and a shape", () => {
    expect(Progress).type.toBeCallableWith(h, { props: { value: 0.5, shape: "circle", tint: "blue" } })
    expect(Progress).type.not.toBeCallableWith(h, { props: { value: 0.5, shape: "pie" } })
    expect(Progress).type.not.toBeCallableWith(h, { props: {} })
  })

  it("Switch takes a checkbox appearance", () => {
    expect(Switch).type.toBeCallableWith(h, { props: { checked: true, appearance: "checkbox" } })
    expect(Switch).type.not.toBeCallableWith(h, { props: { checked: true, appearance: "radio" } })
  })

  it("WindowDragArea takes children", () => {
    expect(WindowDragArea(h).children).type.toBeCallableWith(h.text.children("Tasks"))
  })
})
