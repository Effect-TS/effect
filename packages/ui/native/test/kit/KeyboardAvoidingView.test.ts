import { KeyboardAvoidingView, type KeyboardAvoidingViewProps } from "@effect/ui-native/kit/KeyboardAvoidingView"
import * as Native from "@effect/ui-native/Native"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { assert, describe, it, onTestFinished } from "vitest"
import * as FakeDevice from "../utils/FakeDevice.ts"
import * as FakeFabric from "../utils/FakeFabric.ts"

const Set = UiSchema.TaggedEnum({ Set: { props: Schema.Unknown } })

// The view fills a parent from `top` to `bottom` points down the surface,
// unless its committed style sets a height or moves it. With `content` it's
// sized by its content and padding instead, and the parent puts it at its
// top, or at its bottom with `anchor: "bottom"`. `padding` is the
// consumer's bottom padding, and a percentage is of the surface's width.
// `style` is the rest of the consumer's style, whose margins and offsets move
// the view as Yoga moves it: from that place, or on the surface if absolute.
const setup = async (initial: KeyboardAvoidingViewProps, layout: {
  readonly top?: number
  readonly bottom?: number
  readonly content?: number
  readonly anchor?: "top" | "bottom"
  readonly padding?: number | `${number}%`
  readonly style?: Native.LayoutStyle
} = {}) => {
  const { anchor = "top", content, padding = 8, style } = layout
  let { bottom = 844, top = 44 } = layout
  const fake = FakeDevice.make("ios", {
    KeyboardObserver: FakeDevice.module().module
  })
  const Screen = Native.component({
    name: "Screen",
    model: Schema.Struct({ props: Schema.Unknown }),
    message: Set
  }).make({
    init: () => ({ props: initial }),
    update: { Set: ($, { props }) => $.set({ props }) },
    view: (h, model) =>
      KeyboardAvoidingView(h, {
        props: model.props as KeyboardAvoidingViewProps,
        view: (avoiding) =>
          avoiding.root(
            h.view.style({
              flex: content === undefined ? 1 : undefined,
              paddingBottom: padding,
              ...style
            })
          ).children(
            h.text.children(`inset ${avoiding.inset}`)
          )
      })
  })
  const mounted = await FakeFabric.mount((root) =>
    Effect.provideService(
      Renderer.mount(Screen, {}, root),
      Native.Device,
      fake.device
    )
  )
  const view = () => mounted.find((node) => node.viewName === "RCTView" || node.viewName === "EffectUIKeyboardView")
  mounted.fabric.ui.getBoundingClientRect = (node: any) => {
    const style = node.props
    const pad = typeof style.paddingBottom === "string"
      ? parseFloat(style.paddingBottom) / 100 * 390
      : style.paddingBottom ?? 0
    const height = style.flex === 0
      ? style.height
      : content === undefined
      ? bottom - top
      : content + pad
    const y = anchor === "top" ? top : bottom - height
    // The surface is 844 points tall.
    const points = (value: number | string | undefined) =>
      typeof value === "string" ? parseFloat(value) / 100 * 844 : value
    const up = points(style.bottom ?? style.inset)
    const down = points(style.top ?? style.inset)
    const { marginBottom = 0, marginTop = 0, position } = style
    const offset = position === "static"
      ? marginTop
      : position !== "absolute"
      ? marginTop + (down ?? -(up ?? 0))
      : down !== undefined
      ? down + marginTop - y
      : up !== undefined
      ? 844 - up - marginBottom - height - y
      : marginTop
    return [0, y + offset, 390, height]
  }
  const settle = async () => {
    for (let i = 0; i < 4; i++) await mounted.settle()
  }
  const keyboard = async (screenY: number | undefined) => {
    fake.emit(
      screenY === undefined ? "keyboardWillHide" : "keyboardWillShow",
      {
        endCoordinates: {
          screenX: 0,
          screenY: screenY ?? 844,
          width: 390,
          height: 300
        }
      }
    )
    await settle()
  }
  const laidOut = async () => {
    mounted.fabric.emit(view(), "topLayout", { layout: {} })
    await settle()
  }
  const setProps = async (props: KeyboardAvoidingViewProps) => {
    mounted.root.send(Set.Set({ props }))
    await settle()
  }
  const move = (by: number) => {
    top += by
    bottom += by
  }
  return { ...mounted, view, keyboard, layout: laidOut, setProps, move }
}

describe("KeyboardAvoidingView", () => {
  it("pads the view, follows offset and enabled props, and resets on hide", async () => {
    const screen = await setup({})
    await screen.keyboard(544)
    assert.strictEqual(screen.view().props.paddingBottom, 308)
    assert.include(screen.printed(), "inset 300")
    await screen.layout()
    assert.strictEqual(screen.view().props.paddingBottom, 308)
    await screen.setProps({ offset: 20 })
    assert.strictEqual(screen.view().props.paddingBottom, 328)
    await screen.setProps({ enabled: false })
    assert.strictEqual(screen.view().props.paddingBottom, 8)
    assert.include(screen.printed(), "inset 0")
    await screen.setProps({ offset: 0, enabled: true })
    assert.strictEqual(screen.view().props.paddingBottom, 308)
    await screen.keyboard(undefined)
    assert.strictEqual(screen.view().props.paddingBottom, 8)
    assert.include(screen.printed(), "inset 0")
    await screen.close()
  })

  it("shortens the view with height behavior across layouts, resizes, and hide", async () => {
    const screen = await setup({ behavior: "height" })
    await screen.layout()
    await screen.keyboard(544)
    assert.strictEqual(screen.view().props.height, 500)
    assert.strictEqual(screen.view().props.flex, 0)
    await screen.layout()
    await screen.layout()
    assert.strictEqual(screen.view().props.height, 500)
    await screen.keyboard(600)
    assert.strictEqual(screen.view().props.height, 556)
    await screen.keyboard(undefined)
    assert.strictEqual(screen.view().props.flex, 1)
    await screen.close()
  })

  it("moves the view up with position behavior across layouts", async () => {
    const screen = await setup({ behavior: "position" })
    await screen.keyboard(544)
    assert.strictEqual(screen.view().props.bottom, 300)
    await screen.layout()
    await screen.layout()
    assert.strictEqual(screen.view().props.bottom, 300)
    // Its parent moves it while the keyboard is hidden, which sends no layout
    // event, as a Modal does once it knows its size.
    await screen.keyboard(undefined)
    screen.move(48)
    await screen.keyboard(544)
    assert.strictEqual(screen.view().props.bottom, 348)
    await screen.close()
  })

  // Each rests on the surface's bottom edge, at 844 points.
  it.each([
    ["relative with top", { top: 0 }],
    ["relative with inset", { inset: 10 }, 734],
    ["relative with a percentage", { top: "50%" }, 322],
    ["static", { position: "static", top: 50 }],
    ["absolute with bottom", { position: "absolute", bottom: 0 }],
    ["absolute with top", { position: "absolute", top: 744 }],
    ["absolute without offsets", { position: "absolute" }]
  ] as Array<[string, Native.LayoutStyle, top?: number]>)(
    "puts a view that is %s on the keyboard's edge",
    async (_, style, top = 744) => {
      const screen = await setup({ behavior: "position" }, { content: 92, top, style })
      const edge = () => {
        const [, y, , height] = screen.fabric.ui.getBoundingClientRect(screen.view(), true)!
        return y! + height!
      }
      await screen.layout()
      assert.strictEqual(edge(), 844)
      await screen.keyboard(544)
      await screen.layout()
      assert.strictEqual(edge(), 544)
      // Changing it can blur the focused input, which hides the keyboard.
      assert.strictEqual(screen.view().props.position, style.position)
      assert.include(screen.printed(), "inset 300")
      await screen.keyboard(undefined)
      assert.strictEqual(edge(), 844)
      await screen.close()
    }
  )

  // Alone, as it sets React Native's component registry, a global.
  it.each([false, true])(
    "moves up to its top limit, and gives the native view what it needs to follow the keyboard where the build has it (native view: %s)",
    { concurrent: false },
    async (native) => {
      const registry = globalThis as {
        __nativeComponentRegistry__hasComponent?: (name: string) => boolean
      }
      if (native) {
        registry.__nativeComponentRegistry__hasComponent = (name) => name === "EffectUIKeyboardView"
        onTestFinished(() => {
          delete registry.__nativeComponentRegistry__hasComponent
        })
      }
      const props = { behavior: "position", offset: 20, topLimit: 100 } as const
      const screen = await setup(props, { top: 344 })
      const committed = () => {
        const { props, viewName } = screen.view()
        return [viewName, props.bottom ?? 0, props.keyboardInset, props.keyboardOffset, props.keyboardTopLimit]
      }
      const expected = (inset: number) =>
        native
          ? ["EffectUIKeyboardView", inset, inset, 20, 100]
          : ["RCTView", inset, undefined, undefined, undefined]
      await screen.layout()
      assert.deepStrictEqual(committed(), expected(0))
      await screen.keyboard(744)
      assert.deepStrictEqual(committed(), expected(120))
      await screen.keyboard(544)
      assert.deepStrictEqual(committed(), expected(244))
      await screen.keyboard(undefined)
      assert.deepStrictEqual(committed(), expected(0))
      await screen.setProps({ ...props, enabled: false })
      assert.notExists(screen.view().props.keyboardInset)
      assert.strictEqual(screen.view().viewName, expected(0)[0])
      await screen.close()
    }
  )

  // In each, the adjustment moves the view's bottom edge differently, and
  // the inset settles at once.
  it.each(
    [
      [
        "grows down with its padding",
        {},
        { content: 400 },
        448,
        "paddingBottom",
        12
      ],
      [
        "grows up with its padding",
        {},
        {
          content: 400,
          anchor: "bottom",
          bottom: 452
        },
        448,
        "paddingBottom",
        12
      ],
      // 10% is 39 points.
      [
        "shrinks as its padding replaces a percentage",
        {},
        {
          content: 400,
          padding: "10%"
        },
        479,
        "paddingBottom",
        4
      ],
      [
        "shortens from its top",
        { behavior: "height" },
        {
          content: 400,
          anchor: "bottom",
          bottom: 452
        },
        448,
        "height",
        404
      ]
    ] as const
  )(
    "keeps one inset however often a view that %s lays out",
    async (_, props, layout, keyboard, prop, value) => {
      const screen = await setup(props, layout)
      await screen.layout()
      await screen.keyboard(keyboard)
      for (let i = 0; i < 6; i++) {
        await screen.layout()
        assert.strictEqual(screen.view().props[prop], value)
        assert.include(screen.printed(), "inset 4")
      }
      await screen.keyboard(undefined)
      await screen.layout()
      assert.include(screen.printed(), "inset 0")
      await screen.keyboard(keyboard)
      await screen.layout()
      assert.strictEqual(screen.view().props[prop], value)
      await screen.close()
    }
  )

  it("adds up movements of less than a point", async () => {
    const screen = await setup({})
    await screen.keyboard(544)
    for (let i = 0; i < 8; i++) {
      screen.move(0.5)
      await screen.layout()
    }
    assert.strictEqual(screen.view().props.paddingBottom, 312)
    assert.include(screen.printed(), "inset 304")
    await screen.close()
  })
})
