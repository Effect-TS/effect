import { Pressable } from "@effect/ui-native/kit/Pressable"
import * as Native from "@effect/ui-native/Native"
import * as Schema from "effect/Schema"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { assert, describe, it } from "vitest"
import * as FakeFabric from "../utils/FakeFabric.ts"

const sounds = { played: 0 }
const device = {
  color: (color: unknown) => `processed ${String(color)}`,
  module: (name: string) =>
    name === "SoundManager"
      ? { playTouchSound: () => sounds.played++ }
      : undefined
}

// A native prop given directly, which a Pressable's ripple leaves alone.
const raw = { type: "RippleAndroid", color: 0xffff0000 }

const Message = UiSchema.TaggedEnum({ Got: { event: Schema.String } })
const got = (event: string) => Message.Got({ event })

const Rows = Native.component({
  name: "Rows",
  model: Schema.Struct({ log: Schema.Array(Schema.String) }),
  message: Message
}).make({
  init: () => ({ log: [] }),
  update: {
    Got: ($, { event }) => $.evolve({ log: (log) => [...log, event] })
  },
  view: (h) =>
    Pressable(h, {
      onPress: got("outer"),
      props: { android_disableSound: true }
    }).children(
      Pressable(h, {
        onPress: got("press"),
        onPressIn: got("in"),
        onPressOut: got("out"),
        onLongPress: got("long"),
        onHoverIn: got("hover in"),
        onHoverOut: got("hover out"),
        props: {
          delayLongPress: 30,
          pressedStyle: { opacity: 0.5 },
          android_ripple: { color: "red" }
        }
      }).style({ padding: 2 }).children(h.text("Row")),
      Pressable(h, {
        onPress: got("disabled"),
        props: { disabled: true }
      }).children(h.text("Off")),
      h.view.prop("testID", "raw").prop("nativeBackgroundAndroid", raw)
    )
})

const at = (x: number, down: boolean) => {
  const touch = { pageX: x, pageY: 10 }
  return { touches: down ? [touch] : [], changedTouches: [touch] }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// A runtime recognizes one touch at a time, so the tests take turns.
describe("Pressable", { concurrent: false }, () => {
  it("presses in, shows the pressed style for at least 130 ms, and long presses instead of pressing", async () => {
    const { fabric, find, root, settle } = await FakeFabric.mount(
      (container) => Renderer.mount(Rows, {}, container),
      device
    )
    const text = find(FakeFabric.byText("Row"))
    const row = () => find((n) => n.props.padding === 2)
    fabric.place(row(), [0, 0, 100, 40])
    const log = () => root.model()!.log

    fabric.emit(text, "topTouchStart", at(10, true))
    await settle()
    assert.strictEqual(row().props.opacity, 0.5)
    fabric.emit(text, "topTouchEnd", at(10, false))
    await settle()
    assert.deepStrictEqual(log(), ["in", "press"])
    assert.strictEqual(row().props.opacity, 0.5)
    await sleep(150)
    assert.deepStrictEqual(log(), ["in", "press", "out"])
    assert.isUndefined(row().props.opacity)
    assert.strictEqual(sounds.played, 1)
    assert.deepStrictEqual(row().props.nativeBackgroundAndroid, {
      type: "RippleAndroid",
      color: "processed red",
      borderless: false,
      rippleRadius: undefined,
      alpha: null
    })
    assert.deepStrictEqual(
      find((n) => n.props.testID === "raw").props.nativeBackgroundAndroid,
      raw
    )
    assert.deepStrictEqual(fabric.commands, [
      [row().tag, "hotspotUpdate", [10, 10]],
      [row().tag, "setPressed", [true]],
      [row().tag, "setPressed", [false]]
    ])

    fabric.emit(text, "topTouchStart", at(10, true))
    await sleep(50)
    fabric.emit(text, "topTouchEnd", at(10, false))
    // Ending outside the row doesn't press it.
    fabric.emit(text, "topTouchStart", at(10, true))
    fabric.emit(text, "topTouchEnd", at(150, false))
    await sleep(150)
    assert.deepStrictEqual(log().slice(3), ["in", "long", "out", "in", "out"])
  })

  it("passes a touch on a disabled Pressable to the one around it", async () => {
    const { fabric, find, root, settle } = await FakeFabric.mount((container) => Renderer.mount(Rows, {}, container))
    const text = find(FakeFabric.byText("Off"))
    fabric.emit(text, "topTouchStart", at(10, true))
    fabric.emit(text, "topTouchEnd", at(10, false))
    await settle()
    assert.deepStrictEqual(root.model()!.log, ["outer"])
    const off = find((n) => n.props.accessibilityState !== undefined)
    assert.deepStrictEqual(off.props.accessibilityState, { disabled: true })
    assert.include(FakeFabric.print([off]), "Off")
  })

  it("hovers in and out as a pointer enters and leaves", async () => {
    const { fabric, find, root, settle } = await FakeFabric.mount((container) => Renderer.mount(Rows, {}, container))
    const row = find((n) => n.props.padding === 2)
    fabric.emit(row, "topPointerEnter", {})
    fabric.emit(row, "topPointerLeave", {})
    await settle()
    assert.deepStrictEqual(root.model()!.log, ["hover in", "hover out"])
  })

  it("applies and restores experimental_ background gradient keys in pressedStyle", async () => {
    const base: ReadonlyArray<Native.Gradient> = [
      { type: "linear-gradient", direction: { type: "angle", value: 0 }, colorStops: [] }
    ]
    const pressed: ReadonlyArray<Native.Gradient> = [
      { type: "linear-gradient", direction: { type: "angle", value: 90 }, colorStops: [] }
    ]
    const pressedSize = [{ x: "50%", y: "50%" }] as const
    const Card = Native.component({
      name: "Card",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        Pressable(h, {
          props: { pressedStyle: { backgroundImage: pressed, backgroundSize: pressedSize } }
        }).style({ backgroundImage: base }).children(h.text("Card"))
    })
    const { close, fabric, find, settle } = await FakeFabric.mount((container) => Renderer.mount(Card, {}, container))
    const card = () => find(FakeFabric.byName("RCTView"))
    assert.deepStrictEqual(card().props.experimental_backgroundImage, base)

    fabric.emit(card(), "topTouchStart", at(10, true))
    await settle()
    assert.deepStrictEqual(card().props.experimental_backgroundImage, pressed)
    assert.deepStrictEqual(card().props.experimental_backgroundSize, pressedSize)
    assert.isUndefined(card().props.backgroundImage)

    fabric.emit(card(), "topTouchCancel", at(10, false))
    await settle()
    assert.deepStrictEqual(card().props.experimental_backgroundImage, base)
    assert.isUndefined(card().props.experimental_backgroundSize)
    await close()
  })

  it("presses when getBoundingClientRect is offset from touch page coordinates", async () => {
    const Button = Native.component({
      name: "Button",
      model: Schema.Number,
      message: Message
    }).make({
      init: () => 0,
      update: { Got: ($) => $.set($.model + 1) },
      view: (h) =>
        Pressable(h, { onPress: got("press") })
          .style({ height: 100 })
          .children(h.text("Tap"))
    })
    const { close, fabric, find, root, settle } = await FakeFabric.mount(
      (container) => Renderer.mount(Button, {}, container)
    )
    const button = find(FakeFabric.byName("RCTView"))
    const label = button.children[0]!
    fabric.place(button, [0, 100, 300, 100])
    fabric.place(label, [16, 170, 120, 20])
    // Android Fabric includes viewportOffset in getBoundingClientRect while
    // touch pageX/pageY stay relative to the root view.
    const rawRect = fabric.ui.getBoundingClientRect
    fabric.ui.getBoundingClientRect = (node, includeTransform) => {
      const rect = rawRect(node, includeTransform)
      return rect == null ? rect : [rect[0]!, rect[1]! - 58, rect[2]!, rect[3]!]
    }
    const payload = (
      pageX: number,
      pageY: number,
      locationX: number,
      locationY: number,
      down: boolean
    ) => {
      const touch = { pageX, pageY, locationX, locationY }
      return { touches: down ? [touch] : [], changedTouches: [touch] }
    }

    // Tap in the lower 40% directly on the Pressable view.
    fabric.emit(button, "topTouchStart", payload(50, 185, 50, 85, true))
    fabric.emit(button, "topTouchMove", payload(50, 186, 50, 86, true))
    fabric.emit(button, "topTouchEnd", payload(50, 186, 50, 86, false))
    await settle()
    assert.strictEqual(root.model(), 1)

    // Tap on a child view near the bottom of the Pressable.
    fabric.emit(label, "topTouchStart", payload(50, 185, 34, 15, true))
    fabric.emit(label, "topTouchMove", payload(50, 186, 34, 16, true))
    fabric.emit(label, "topTouchEnd", payload(50, 186, 34, 16, false))
    await settle()
    assert.strictEqual(root.model(), 2)

    // Dragging beyond pressRetentionOffset (20 dp) outside the bottom drops the press.
    fabric.emit(label, "topTouchStart", payload(50, 185, 34, 15, true))
    fabric.emit(label, "topTouchMove", payload(50, 225, 34, 55, true))
    fabric.emit(label, "topTouchEnd", payload(50, 225, 34, 55, false))
    await settle()
    assert.strictEqual(root.model(), 2)
    await close()
  })

  it("presses text inside text when native measures the nested text as zeros", async () => {
    const Link = Native.component({
      name: "Link",
      model: Schema.Number,
      message: Message
    }).make({
      init: () => 0,
      update: { Got: ($) => $.set($.model + 1) },
      view: (h) =>
        h.text.children(
          "Agree to ",
          h.text.on("press", got("terms")).children("Terms"),
          "."
        )
    })
    const { close, fabric, find, root, settle } = await FakeFabric.mount(
      (container) => Renderer.mount(Link, {}, container)
    )
    const outer = find((n) => n.name === "RCTParagraph" || n.children.some((c) => typeof c !== "string" && c.name === "RCTVirtualText"))
    const inner = find(FakeFabric.byText("Terms"))
    fabric.place(outer, [0, 200, 300, 40])
    fabric.place(inner, [0, 0, 0, 0])
    const payload = (down: boolean) => {
      const touch = { pageX: 120, pageY: 220 }
      return { touches: down ? [touch] : [], changedTouches: [touch] }
    }
    fabric.emit(inner, "topTouchStart", payload(true))
    fabric.emit(inner, "topTouchEnd", payload(false))
    await settle()
    assert.strictEqual(root.model(), 1)
    await close()
  })
})
