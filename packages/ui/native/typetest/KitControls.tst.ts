import type { Native } from "@effect/ui-native"
import { Button, Glass, Progress, Segmented, SFSymbol, Switch, WindowDragArea } from "@effect/ui-native/kit"
import { describe, expect, it } from "tstyche"

type Msg = { readonly _tag: "Picked"; readonly index: number } | { readonly _tag: "Added" }
declare const h: Native.H<Msg>

describe("kit controls", () => {
  it("types props, children and fallbacks", () => {
    expect(Glass(h, { props: { cornerRadius: 12, tint: "#0006", material: "hudWindow" } }).children)
      .type.toBeCallableWith(h.text.children("Inbox"))
    expect(Glass).type.not.toBeCallableWith(h, { props: { material: "frosted" } })

    expect(SFSymbol).type.toBeCallableWith(h, {
      props: { name: "plus", size: 17, weight: "semibold", tint: "red", accessibilityLabel: "Add" },
      fallback: h.text.children("+")
    })
    expect(SFSymbol).type.not.toBeCallableWith(h, { props: { size: 17 } })
    expect(SFSymbol).type.not.toBeCallableWith(h, { props: { name: "plus", weight: "fat" } })

    expect(Progress).type.toBeCallableWith(h, { props: { value: 0.5, shape: "circle", tint: "blue" } })
    expect(Progress).type.not.toBeCallableWith(h, { props: { value: 0.5, shape: "pie" } })
    expect(Progress).type.not.toBeCallableWith(h, { props: {} })

    expect(Switch).type.toBeCallableWith(h, { props: { checked: true, appearance: "checkbox" } })
    expect(Switch).type.not.toBeCallableWith(h, { props: { checked: true, appearance: "radio" } })

    expect(WindowDragArea(h).children).type.toBeCallableWith(h.text.children("Tasks"))
  })

  it("types Segmented and Button events and rejects onPress", () => {
    expect(Segmented).type.toBeCallableWith(h, {
      props: { segments: ["All", { label: "Done", symbol: "checkmark" }], selected: 0, size: "small" },
      onChange: ({ index }: { readonly index: number }) => ({ _tag: "Picked", index }) as const,
      onActivate: () => undefined
    })
    expect(Segmented).type.not.toBeCallableWith(h, {
      props: { segments: ["All"] },
      onChange: () => ({ _tag: "Other" }) as const
    })

    expect(Button).type.toBeCallableWith(h, {
      props: { symbol: "plus", label: "New", bezel: "plain", size: "large" },
      onActivate: { _tag: "Added" } as const
    })
    expect(Button).type.not.toBeCallableWith(h, { props: {}, onPress: { _tag: "Added" } as const })
  })
})
