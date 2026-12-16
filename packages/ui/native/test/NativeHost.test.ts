import * as Native from "@effect/ui-native/Native"
import * as NativeHost from "@effect/ui-native/NativeHost"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { describe, it } from "vitest"
import * as FakeFabric from "./utils/FakeFabric.ts"

const Message = UiSchema.TaggedEnum({
  Pressed: {},
  Typed: { value: Schema.String },
  Scrolled: { event: Schema.String, y: Schema.Number },
  Toggled: {}
})

const Counter = Native.component({
  name: "Counter",
  model: Schema.Struct({
    count: Schema.Number,
    name: Schema.String,
    on: Schema.Boolean,
    y: Schema.Number,
    events: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({ count: 0, name: "", on: false, y: 0, events: [] }),
  update: {
    Pressed: ($) => $.evolve({ count: (count) => count + 1, name: () => "" }),
    // Keeps the name upper case, so an edit in lower case is replaced.
    Typed: ($, { value }) => $.evolve({ name: value.toUpperCase() }),
    Scrolled: ($, { event, y }) => $.evolve({ y, events: (events) => [...events, event] }),
    Toggled: ($) => $.evolve({ on: (on) => !on })
  },
  view: (h, model) =>
    h.view.style({ flex: 1 }).children(
      h.view.style({ padding: 8 }).on("press", Message.Pressed()).children(
        h.text.children("Count ", String(model.count))
      ),
      h.input.value(model.name).placeholder("Name").on(
        "input",
        ({ value }) => value.length > 4 ? undefined : Message.Typed({ value })
      ),
      h.text.children(
        "Hello, ",
        h.text.style({ fontWeight: "bold" }).children(model.name)
      ),
      h.view.style(model.on ? { backgroundColor: "red" } : {}).children(),
      h.scroll.horizontal(model.on)
        .contentContainerStyle(
          model.on ? { padding: 4 } : { padding: 8, flexDirection: "column" }
        )
        .on("scroll", ({ y }) => Message.Scrolled({ event: "scroll", y }))
        .on("momentumScrollEnd", ({ y }) => Message.Scrolled({ event: "momentumScrollEnd", y }))
        .on("contentSizeChange", ({ height }) => Message.Scrolled({ event: "contentSizeChange", y: height }))
        .children(h.text.on("press", Message.Pressed()).children("Row")),
      h.text.children(`y ${model.y} ${model.events.join(",")}`)
    )
})

const setup = async () => {
  const colors: Array<unknown> = []
  const mounted = await FakeFabric.mount(
    (root) => Renderer.mount(Counter, {}, root),
    {
      color: (color) => {
        colors.push(color)
        return `processed ${String(color)}`
      }
    }
  )
  return { ...mounted, colors }
}

const touch = FakeFabric.touch

describe("NativeHost", () => {
  it("presses the nearest view with a press handler, unless cancelled or outside it", async () => {
    const { fabric, find, printed, settle } = await setup()
    const label = find(FakeFabric.byText("Count 0"))
    const button = find((n) => n.props.padding === 8)
    Assert.strictEquals(button.props.collapsable, false)
    fabric.place(button, [0, 0, 100, 40])
    touch(fabric, label, "topTouchCancel")
    touch(fabric, label, "topTouchEnd", { pageX: 50, pageY: 61 })
    await settle()
    Assert.includes(printed(), "<RCTText>Count 0</>")
    touch(fabric, label, "topTouchEnd", { pageX: 50, pageY: 59 })
    await settle()
    Assert.includes(printed(), "<RCTText>Count 1</>")
  })

  it("leaves a press to a scroll view that drags under it or is coasting", async () => {
    const { fabric, find, printed, settle } = await setup()
    const row = find(FakeFabric.byText("Row"))
    const scroll = find(FakeFabric.byName("RCTScrollView"))
    fabric.emit(row, "topTouchStart", {})
    fabric.emit(scroll, "topScrollBeginDrag", {})
    fabric.emit(row, "topTouchEnd", {})
    fabric.emit(scroll, "topMomentumScrollBegin", {})
    touch(fabric, row)
    fabric.emit(scroll, "topMomentumScrollEnd", {})
    touch(fabric, row)
    await settle()
    Assert.includes(printed(), "<RCTText>Count 0</>")
    await new Promise((resolve) => setTimeout(resolve, 20))
    touch(fabric, row)
    await settle()
    Assert.includes(printed(), "<RCTText>Count 1</>")
  })

  it("sends an input's value back when it differs from the edit or the edit is rejected", async () => {
    const { close, fabric, find, printed, settle } = await setup()
    const input = () => find(FakeFabric.byName("AndroidTextInput"))
    fabric.emit(input(), "topChange", { text: "tim", eventCount: 1 })
    await settle()
    Assert.strictEquals(input().props.text, "TIM")
    Assert.strictEquals(input().props.mostRecentEventCount, 1)
    Assert.includes(printed(), "<RCTText>Hello, <RCTVirtualText>TIM</></>")

    const before = input()
    fabric.emit(before, "topChange", { text: "TIMO", eventCount: 2 })
    await settle()
    Assert.includes(printed(), "<RCTVirtualText>TIMO</>")
    // Native shows "TIMO" already, so the field isn't cloned.
    Assert.strictEquals(input(), before)

    // Nothing renders for a rejected edit, so the host puts "TIMO" back and commits it.
    fabric.emit(before, "topChange", { text: "TIMOS", eventCount: 3 })
    await settle()
    Assert.strictEquals(input().props.text, "TIMO")
    touch(fabric, find(FakeFabric.byText("Count 0")))
    await settle()
    const tag = input().tag
    // A rejected edit whose field's parent is removed before restore sends no command.
    fabric.emit(input(), "topChange", { text: "TIMOS", eventCount: 4 })
    await close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    Assert.equals(fabric.commands, [
      [tag, "setTextAndSelection", [1, "TIM", -1, -1]],
      [tag, "setTextAndSelection", [3, "TIMO", -1, -1]],
      [tag, "setTextAndSelection", [3, "", -1, -1]]
    ])
  })

  it("clones only the changed path", async () => {
    const { fabric, find, settle, root } = await setup()
    fabric.reset()
    root.send(Message.Pressed())
    await settle()
    Assert.includes(FakeFabric.print(fabric.committed()), "Count 1")
    Assert.strictEquals(fabric.calls.createNode, undefined)
    // The raw text, then its text, button and the outer view.
    Assert.strictEquals(fabric.calls.cloneNodeWithNewProps, 1)
    Assert.strictEquals(fabric.calls.cloneNodeWithNewChildren, 3)
    Assert.strictEquals(fabric.calls.completeRoot, 1)
    Assert.defined(find(FakeFabric.byText("Count 1")))
  })

  it("processes colours and removes a style property", async () => {
    const { colors, find, root, settle } = await setup()
    root.send(Message.Toggled())
    await settle()
    Assert.equals(colors, ["red"])
    const red = () =>
      FakeFabric.find(
        find(FakeFabric.byName("RCTView")).children,
        (n) => n.props.backgroundColor !== undefined
      )
    Assert.strictEquals(red()?.props.backgroundColor, "processed red")
    root.send(Message.Toggled())
    await settle()
    Assert.isUndefined(red())
  })

  it("processes a colour string once, even when it has no native value", () => {
    const colors: Array<unknown> = []
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({ color: (c) => void colors.push(c) })
    })
    for (let i = 0; i < 3; i++) {
      const view = host.createElement("view", {})
      host.setProp(view, "backgroundColor", "oklch(0.6 0.2 250)")
      host.insertBefore(root, view, undefined)
    }
    host.commit!()
    Assert.equals(colors, ["oklch(0.6 0.2 250)"])
  })

  it("holds a scroll view's children in its styled content view and maps scroll events", async () => {
    const { fabric, find, printed, root, settle } = await setup()
    Assert.includes(
      printed(),
      "<RCTScrollView><RCTScrollContentView><RCTText>Row</></></>"
    )
    const scroll = find(FakeFabric.byName("RCTScrollView"))
    // Android sends momentum events only when asked.
    Assert.strictEquals(scroll.props.sendMomentumEvents, true)
    Assert.equals(scroll.children[0]!.props, {
      collapsable: false,
      padding: 8,
      flexDirection: "column",
      onLayout: true
    })
    const metrics = {
      contentOffset: { x: 0, y: 120 },
      contentSize: { width: 100, height: 900 },
      layoutMeasurement: { width: 100, height: 300 }
    }
    fabric.emit(scroll, "topScroll", metrics)
    fabric.emit(scroll, "topMomentumScrollEnd", {
      ...metrics,
      contentOffset: { x: 0, y: 200 }
    })
    fabric.emit(scroll.children[0]!, "topLayout", {
      layout: { x: 0, y: 0, width: 100, height: 900 }
    })
    await settle()
    Assert.includes(
      printed(),
      "y 900 scroll,momentumScrollEnd,contentSizeChange"
    )

    root.send(Message.Toggled())
    await settle()
    const horizontal = find(FakeFabric.byName("AndroidHorizontalScrollView"))
    Assert.includes(
      printed(),
      "<AndroidHorizontalScrollView><AndroidHorizontalScrollContentView><RCTText>Row</></></>"
    )
    // Native can't change a view's type, so the views are new ones.
    Assert.notStrictEquals(horizontal.tag, scroll.tag)
    Assert.notStrictEquals(horizontal.children[0]!.tag, scroll.children[0]!.tag)
    Assert.strictEquals(horizontal.props.flexDirection, "row")
    Assert.strictEquals(horizontal.props.overflow, "scroll")
    // Without a direction in the content style, horizontal content is a row.
    Assert.equals(horizontal.children[0]!.props, {
      collapsable: false,
      padding: 4,
      flexDirection: "row",
      onLayout: true
    })

    root.send(Message.Toggled())
    await settle()
    Assert.strictEquals(
      find(FakeFabric.byName("RCTScrollContentView")).props.flexDirection,
      "column"
    )
  })

  // FakeFabric fails a commit that gives a tag a new parent, as Fabric does.
  it("rebuilds a node that changes parent, and keeps one moved among siblings or away and back within a commit", () => {
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({ os: "android" })
    })
    const outer = host.createElement("text", {})
    const box = host.createElement("view", {})
    const inner = host.createElement("text", {})
    host.insertBefore(inner, host.createText("moving"), undefined)
    host.insertBefore(root, outer, undefined)
    host.insertBefore(root, box, undefined)
    host.insertBefore(outer, inner, undefined)
    host.commit!()
    Assert.strictEquals(
      FakeFabric.print(fabric.committed()),
      "<RCTText><RCTVirtualText>moving</></><RCTView></>"
    )

    host.insertBefore(box, inner, undefined)
    host.commit!()
    Assert.strictEquals(
      FakeFabric.print(fabric.committed()),
      "<RCTText></><RCTView><RCTText>moving</></>"
    )

    const sibling = host.createElement("view", {})
    host.insertBefore(box, sibling, undefined)
    host.commit!()
    const moved = FakeFabric.find(
      fabric.committed(),
      FakeFabric.byText("moving")
    )!
    host.insertBefore(box, inner, undefined)
    host.commit!()
    Assert.strictEquals(
      FakeFabric.find(fabric.committed(), FakeFabric.byText("moving"))!.tag,
      moved.tag
    )

    host.insertBefore(outer, inner, undefined)
    host.commit!()
    Assert.strictEquals(
      FakeFabric.print(fabric.committed()),
      "<RCTText><RCTVirtualText>moving</></><RCTView><RCTView></></>"
    )

    const boxTag = FakeFabric.find(
      fabric.committed(),
      FakeFabric.byName("RCTView")
    )!.tag
    // Into another parent while still attached to the root, and back.
    const other = host.createElement("view", {})
    host.insertBefore(root, other, undefined)
    host.insertBefore(other, box, undefined)
    host.insertBefore(root, box, other)
    host.commit!()
    Assert.strictEquals(
      FakeFabric.print(fabric.committed()),
      "<RCTText><RCTVirtualText>moving</></><RCTView><RCTView></></><RCTView></>"
    )
    Assert.strictEquals(
      FakeFabric.find(fabric.committed(), FakeFabric.byName("RCTView"))!.tag,
      boxTag
    )
  })

  it("blurs a focused input that leaves the tree, before native unmounts it, but not one that moves", () => {
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device()
    })
    const form = host.createElement("view", {})
    const other = host.createElement("view", {})
    host.insertBefore(form, host.createElement("input", {}), undefined)
    host.insertBefore(root, form, undefined)
    host.insertBefore(root, other, undefined)
    host.commit!()
    const blurs = () => fabric.commands.filter(([, name]) => name === "blur").length
    const focus = () =>
      fabric.emit(
        FakeFabric.find(
          fabric.committed(),
          FakeFabric.byName("AndroidTextInput")
        )!,
        "topFocus",
        {}
      )

    focus()
    // Into another parent while still attached to the root.
    host.insertBefore(other, form, undefined)
    host.commit!()
    Assert.strictEquals(blurs(), 0)

    host.remove(form)
    host.commit!()
    Assert.strictEquals(blurs(), 1)
  })

  it("sets React Native's text and input defaults for the platform", () => {
    const props = (os: string) => {
      const fabric = FakeFabric.make()
      const { host, root } = NativeHost.make({
        ui: fabric.ui,
        rootTag: 1,
        device: FakeFabric.device({ os })
      })
      const nodes = [
        host.createElement("text", {}),
        host.createElement("input", {})
      ]
      for (const n of nodes) host.insertBefore(root, n, undefined)
      host.commit!()
      // Removing a prop puts its default back.
      for (const value of [false, undefined]) {
        for (const n of nodes) host.setProp(n, "accessible", value)
        host.commit!()
      }
      return fabric.committed().map((n) => n.props)
    }
    const inputDefaults = {
      accessible: true,
      autoCapitalize: "sentences",
      underlineColorAndroid: 0
    }
    Assert.equals(props("android"), [
      { ellipsizeMode: "tail" },
      inputDefaults
    ])
    Assert.equals(props("ios"), [
      { ellipsizeMode: "tail", accessible: true },
      inputDefaults
    ])
  })

  it("commits an object prop only when its value changes", () => {
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({ os: "android" })
    })
    const view = host.createElement("view", {})
    const set = (name: string, value: unknown) => {
      host.setProp(view, name, value)
      host.commit!()
      return fabric.committed()[0]!.props[name]
    }
    host.insertBefore(root, view, undefined)
    const transform = set("transform", [{ rotate: "45deg" }])
    Assert.strictEquals(set("transform", [{ rotate: "45deg" }]), transform)
    Assert.equals(set("transform", [{ rotate: "90deg" }]), [
      { rotate: "90deg" }
    ])
    set("accessibilityState", { disabled: undefined })
    Assert.equals(set("accessibilityState", { selected: true }), {
      selected: true
    })
  })

  it("sends a scroll view's deceleration preset as the platform's rate", () => {
    const rates = (os: string) => {
      const fabric = FakeFabric.make()
      const { host, root } = NativeHost.make({
        ui: fabric.ui,
        rootTag: 1,
        device: FakeFabric.device({ os })
      })
      const scroll = host.createElement("scroll", {})
      host.insertBefore(root, scroll, undefined)
      // The first value creates the view, the others clone it.
      return ["fast", "normal", 0.5].map((value) => {
        host.setProp(scroll, "decelerationRate", value)
        host.commit!()
        return fabric.committed()[0]!.props.decelerationRate
      })
    }
    // As React Native's `processDecelerationRate` maps them.
    Assert.equals(rates("ios"), [0.99, 0.998, 0.5])
    Assert.equals(rates("android"), [0.9, 0.985, 0.5])
  })

  it("runs the Host operations on committed nodes", async () => {
    const { fabric, made, find } = await setup()
    const input = find(FakeFabric.byName("AndroidTextInput"))
    const node = input.handle as NativeHost.NativeNode
    made.operations.focus(node)
    made.operations.scrollTo(node, 0, 40)
    made.operations.scrollToEnd(node)
    made.operations.command(node, "clear")
    fabric.ui.getBoundingClientRect = (_, onScreen) => onScreen ? [1, 2, 3, 4] : [5, 6, 7, 8]
    Assert.equals(made.operations.measure(node), {
      x: 1,
      y: 2,
      width: 3,
      height: 4
    })
    Assert.equals(fabric.commands, [
      [input.tag, "focus", []],
      [input.tag, "scrollTo", [0, 40, true]],
      [input.tag, "scrollToEnd", [true]],
      [input.tag, "clear", []]
    ])
  })

  it("renders a view another module defines, and bubbles only pointer events from it", () => {
    const fired: Array<unknown> = []
    Native.defineView(() => new Native.Element("toggle"), {
      viewName: (_, host) => host.os === "ios" ? "RCTSwitch" : "AndroidSwitch",
      defaults: { enabled: true, thumbTintColor: 0x7fff0000 },
      props: { checked: (n, value, host) => host.set(n, "value", value) },
      events: { topTouchMove: (_, payload) => fired.push(["hook", payload]) }
    })
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({ os: "ios", color: (c) => `processed ${c}` })
    })
    const dispatch = (name: string, handler: unknown, payload: unknown) => fired.push([name, handler, payload]) > 0
    const box = host.createElement("view", {})
    const toggle = host.createElement("toggle", {})
    host.setProp(toggle, "checked", true)
    host.setEvents(
      box,
      { valueChange: "box", pointerDown: "box", pointerEnter: "box" },
      dispatch,
      {}
    )
    host.setEvents(toggle, { valueChange: "toggle" }, dispatch, {})
    host.insertBefore(root, box, undefined)
    host.insertBefore(box, toggle, undefined)
    host.commit!()
    const shadow = () => FakeFabric.find(fabric.committed(), FakeFabric.byName("RCTSwitch"))!
    Assert.equals(shadow().props, {
      enabled: true,
      thumbTintColor: 0x7fff0000,
      value: true,
      onValueChange: true
    })
    // A removed colour goes back to the default as it was at mount.
    for (const color of ["blue", undefined]) {
      host.setProp(toggle, "thumbTintColor", color)
      host.commit!()
    }
    Assert.strictEquals(shadow().props.thumbTintColor, 0x7fff0000)

    fabric.emit(shadow(), "topValueChange", { value: false })
    // The touch recognizer doesn't hide touches from a kind's hooks.
    fabric.emit(shadow(), "topTouchMove", { touches: [] })
    // The toggle has been cloned since its first commit.
    fabric.emit(shadow(), "topPointerDown", { pointerId: 1 })
    fabric.emit(shadow(), "topPointerEnter", { pointerId: 1 })
    Assert.equals(fired, [
      ["valueChange", "toggle", { value: false }],
      ["hook", { touches: [] }],
      ["pointerDown", "box", { pointerId: 1 }]
    ])

    host.setEvents(toggle, {}, dispatch, {})
    host.setProp(toggle, "enabled", false)
    host.commit!()
    Assert.strictEquals(shadow().props.enabled, false)
    host.setProp(toggle, "enabled", undefined)
    host.commit!()
    Assert.equals(shadow().props, {
      enabled: true,
      thumbTintColor: 0x7fff0000,
      value: true
    })
    fabric.emit(shadow(), "topValueChange", { value: true })
    Assert.strictEquals(fired.length, 3)
  })

  it("hands a wrapped node's layout from one wrapper kind to another", () => {
    const wrapper = (tag: string, outer: RegExp) =>
      Native.defineView(() => new Native.Element(tag), {
        viewName: tag,
        attach: () => ({ outer, props: {} })
      })
    wrapper("marginWrap", /^margin$/)
    wrapper("widthWrap", /^width$/)
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({ os: "android" })
    })
    const box = host.createElement("view", {})
    host.setProp(box, "margin", 4)
    host.setProp(box, "width", 100)
    const a = host.createElement("marginWrap", {})
    host.insertBefore(root, box, undefined)
    host.insertBefore(box, a, undefined)
    host.commit!()
    // The renderer inserts a replacement before it removes the old node.
    host.insertBefore(box, host.createElement("widthWrap", {}), a)
    host.remove(a)
    host.commit!()
    const [b] = fabric.committed()
    Assert.strictEquals(FakeFabric.print([b!]), "<widthWrap><RCTView></></>")
    Assert.equals(b!.props, { width: 100 })
    Assert.equals(b!.children[0]!.props, { margin: 4 })
  })

  it("renders each surface of a UIManager with its own options", () => {
    const fabric = FakeFabric.make()
    const surface = (rootTag: number, os: string, color: number) => {
      const { host, root } = NativeHost.make({
        ui: fabric.ui,
        rootTag,
        device: FakeFabric.device({ os, color: () => color })
      })
      const scroll = host.createElement("scroll", {})
      host.setProp(scroll, "horizontal", true)
      host.setAttr(scroll, "backgroundColor", "red")
      host.insertBefore(root, scroll, undefined)
      host.insertBefore(root, host.createElement("input", {}), undefined)
      host.commit!()
      return [
        FakeFabric.print(fabric.committed()),
        fabric.committed()[0]!.props.backgroundColor
      ]
    }
    Assert.equals(surface(1, "android", 111), [
      "<AndroidHorizontalScrollView><AndroidHorizontalScrollContentView></></><AndroidTextInput></>",
      111
    ])
    Assert.equals(surface(11, "ios", 222), [
      "<RCTScrollView><RCTScrollContentView></></><RCTSinglelineTextInputView></>",
      222
    ])
  })

  it("keeps the input node on multiline changes and applies defaults", () => {
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({
        os: "ios",
        color: (c) => `color:${String(c)}`
      })
    })
    const input = host.createElement("input", {})
    host.insertBefore(root, input, undefined)
    host.commit!()
    const committed = () =>
      FakeFabric.find(
        fabric.committed(),
        FakeFabric.byName("RCTSinglelineTextInputView")
      )!
    const first = committed()
    Assert.strictEquals(first.props.autoCapitalize, "sentences")
    Assert.strictEquals(first.props.underlineColorAndroid, 0)

    host.setProp(input, "multiline", true)
    host.setProp(input, "autoCapitalize", "none")
    host.setProp(input, "underlineColorAndroid", "#3b82f6")
    host.commit!()
    const multi = committed()
    Assert.strictEquals(multi.tag, first.tag)
    Assert.strictEquals(multi.props.multiline, true)
    Assert.strictEquals(multi.props.autoCapitalize, "none")
    Assert.strictEquals(multi.props.underlineColorAndroid, "color:#3b82f6")

    host.setProp(input, "multiline", false)
    host.setProp(input, "underlineColorAndroid", undefined)
    host.commit!()
    const single = committed()
    Assert.strictEquals(single.tag, first.tag)
    Assert.strictEquals(single.props.multiline, false)
    Assert.strictEquals(single.props.underlineColorAndroid, 0)
  })

  it("handles defaultValue, clear, and setSelection", async () => {
    const Msg = UiSchema.TaggedEnum({
      SetDefault: { value: Schema.UndefinedOr(Schema.String) },
      SetBoth: {
        value: Schema.UndefinedOr(Schema.String),
        seed: Schema.UndefinedOr(Schema.String)
      },
      Tick: {}
    })
    const Field = Native.component({
      name: "Field",
      model: Schema.Struct({
        initial: Schema.UndefinedOr(Schema.String),
        value: Schema.UndefinedOr(Schema.String),
        seed: Schema.UndefinedOr(Schema.String),
        ticks: Schema.Number
      }),
      message: Msg
    }).make({
      init: () => ({
        initial: "hello",
        value: "live",
        seed: "seed",
        ticks: 0
      }),
      update: {
        SetDefault: ($, { value }) => $.evolve({ initial: value }),
        SetBoth: ($, { seed, value }) => $.evolve({ value, seed }),
        Tick: ($) => $.evolve({ ticks: (n) => n + 1 })
      },
      view: (h, model) =>
        h.view.children(
          h.input.prop("defaultValue", model.initial).prop("multiline", true),
          h.input.prop("value", model.value).prop("defaultValue", model.seed),
          h.input.prop("defaultValue", model.seed).prop("value", model.value),
          h.text.children(String(model.ticks))
        )
    })
    const { close, fabric, find, made, root, settle } = await FakeFabric.mount(
      (container) => Renderer.mount(Field, {}, container)
    )
    const inputs = () => find(FakeFabric.byName("RCTView")).children
    const input = () => inputs()[0]!
    const node = input().handle as NativeHost.NativeNode
    Assert.strictEquals(input().props.text, "hello")
    Assert.strictEquals(input().props.mostRecentEventCount, 0)
    // Controlled `value` wins over `defaultValue` in either prop order.
    Assert.strictEquals(inputs()[1]!.props.text, "live")
    Assert.strictEquals(inputs()[2]!.props.text, "live")

    // Native edits on an uncontrolled input are not restored.
    fabric.emit(input(), "topChange", { text: "hello!", eventCount: 2 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    Assert.equals(fabric.commands, [])

    Native.setSelection(made.operations, node, 3)
    Native.setSelection(made.operations, node, 1, 4)
    Native.clear(made.operations, node)
    Assert.strictEquals(node.props.text, "")

    // Updating defaultValue replaces text; removing it preserves the latest edit.
    root.send(Msg.SetDefault({ value: "next" }))
    await settle()
    Assert.strictEquals(input().props.text, "next")
    fabric.emit(input(), "topChange", { text: "edited", eventCount: 3 })
    root.send(Msg.SetDefault({ value: undefined }))
    await settle()
    Assert.strictEquals(node.props.text, "edited")
    Assert.strictEquals(input().props.text, "next")

    // Clearing `value` while changing `defaultValue` shows the new default in either order.
    root.send(Msg.SetBoth({ value: undefined, seed: "next" }))
    await settle()
    Assert.strictEquals(inputs()[1]!.props.text, "next")
    Assert.strictEquals(inputs()[2]!.props.text, "next")

    // An unrelated render leaves uncontrolled edits alone.
    const second = inputs()[2]!
    const secondNode = second.handle as NativeHost.NativeNode
    fabric.emit(second, "topChange", { text: "typed", eventCount: 1 })
    root.send(Msg.Tick())
    await settle()
    Assert.strictEquals(secondNode.props.text, "typed")

    const tag = input().tag
    Assert.equals(fabric.commands, [
      [tag, "setTextAndSelection", [2, null, 3, 3]],
      [tag, "setTextAndSelection", [2, null, 1, 4]],
      [tag, "setTextAndSelection", [2, "", 0, 0]],
      [tag, "setTextAndSelection", [2, "next", -1, -1]],
      [inputs()[1]!.tag, "setTextAndSelection", [0, "next", -1, -1]],
      [inputs()[2]!.tag, "setTextAndSelection", [0, "next", -1, -1]]
    ])
    await close()
  })

  it("delivers textLayout and input events", async () => {
    const received: Array<unknown> = []
    const Msg = UiSchema.TaggedEnum({
      Recorded: { entry: Schema.Unknown }
    })
    const record = (entry: unknown) => Msg.Recorded({ entry })
    const Events = Native.component({
      name: "Events",
      model: Schema.Number,
      message: Msg
    }).make({
      init: () => 0,
      update: {
        Recorded: ($, { entry }) => {
          received.push(entry)
          return $.model + 1
        }
      },
      view: (h) =>
        h.view.children(
          h.text
            .on("textLayout", ({ lines }) => record(["textLayout", lines.length, lines[0]?.text]))
            .children("Hi"),
          h.input
            .on("selectionChange", ({ selection }) => record(["selection", selection.start, selection.end]))
            .on("keyPress", ({ key }) => record(["key", key]))
            .on("contentSizeChange", ({ contentSize }) => record(["size", contentSize.width, contentSize.height]))
            .on("endEditing", ({ value }) => record(["endEditing", value]))
        )
    })
    const { close, fabric, find, settle } = await FakeFabric.mount(
      (container) => Renderer.mount(Events, {}, container)
    )
    const text = find(FakeFabric.byName("RCTText"))
    const input = find(FakeFabric.byName("AndroidTextInput"))
    Assert.strictEquals(text.props.onTextLayout, true)
    Assert.strictEquals(input.props.onSelectionChange, true)
    Assert.strictEquals(input.props.onKeyPress, true)
    Assert.strictEquals(input.props.onContentSizeChange, true)
    Assert.strictEquals(input.props.onEndEditing, true)

    fabric.emit(text, "topTextLayout", {
      lines: [{
        text: "Hi",
        x: 0,
        y: 0,
        width: 20,
        height: 18,
        ascender: 14,
        descender: 4,
        capHeight: 12,
        xHeight: 8
      }]
    })
    fabric.emit(input, "topSelectionChange", {
      selection: { start: 1, end: 3 },
      text: "abc",
      target: 1,
      eventCount: 4
    })
    fabric.emit(input, "topKeyPress", { key: "Backspace", eventCount: 5 })
    fabric.emit(input, "topContentSizeChange", {
      contentSize: { width: 100, height: 44 },
      target: 1
    })
    fabric.emit(input, "topEndEditing", {
      text: "done",
      target: 1,
      eventCount: 6
    })
    await settle()

    Assert.equals(received, [
      ["textLayout", 1, "Hi"],
      ["selection", 1, 3],
      ["key", "Backspace"],
      ["size", 100, 44],
      ["endEditing", "done"]
    ])
    await close()
  })

  it("writes experimental_ background gradient prop names for React Native 0.83 compatibility", () => {
    const fabric = FakeFabric.make()
    const { host, root } = NativeHost.make({
      ui: fabric.ui,
      rootTag: 1,
      device: FakeFabric.device({ os: "macos" })
    })
    const view = host.createElement("view", {})
    const image = [{ type: "linear-gradient", direction: { type: "angle", value: 90 }, colorStops: [] }]
    const size = [{ x: "100%", y: "100%" }]
    const position = [{ top: 0, left: 0 }]
    const repeat = [{ x: "no-repeat", y: "no-repeat" }]
    host.setProp(view, "backgroundImage", image)
    host.setProp(view, "backgroundSize", size)
    host.setProp(view, "backgroundPosition", position)
    host.setProp(view, "backgroundRepeat", repeat)
    host.insertBefore(root, view, undefined)
    host.commit!()

    Assert.equals(fabric.committed()[0]!.props, {
      experimental_backgroundImage: image,
      experimental_backgroundSize: size,
      experimental_backgroundPosition: position,
      experimental_backgroundRepeat: repeat
    })

    for (const key of ["backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat"]) {
      host.setProp(view, key, undefined)
    }
    host.commit!()
    Assert.equals(fabric.committed()[0]!.props, {})

    const scroll = host.createElement("scroll", {})
    host.setProp(scroll, "contentContainerStyle", { backgroundImage: image })
    host.insertBefore(root, scroll, undefined)
    host.commit!()
    const inner = () => FakeFabric.find(fabric.committed(), FakeFabric.byName("RCTScrollContentView"))!
    Assert.equals(inner().props, {
      collapsable: false,
      experimental_backgroundImage: image
    })

    host.setProp(scroll, "contentContainerStyle", {})
    host.commit!()
    Assert.equals(inner().props, { collapsable: false })
  })
})
