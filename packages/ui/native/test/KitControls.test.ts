import * as Animation from "@effect/ui-native/kit/Animation"
import { Button } from "@effect/ui-native/kit/Button"
import { Glass } from "@effect/ui-native/kit/Glass"
import { Progress } from "@effect/ui-native/kit/Progress"
import { Segmented } from "@effect/ui-native/kit/Segmented"
import { SFSymbol } from "@effect/ui-native/kit/SFSymbol"
import { Switch } from "@effect/ui-native/kit/Switch"
import { WindowDragArea } from "@effect/ui-native/kit/WindowDragArea"
import * as Native from "@effect/ui-native/Native"
import { pipe } from "effect/Function"
import * as Schema from "effect/Schema"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { assert, describe, it } from "vitest"
import * as FakeAnimated from "./utils/FakeAnimated.ts"
import * as FakeFabric from "./utils/FakeFabric.ts"

const color = (value: unknown) => `processed ${String(value)}`
// The host restores a rejected change a macrotask after the event.
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const Message = UiSchema.TaggedEnum({
  Picked: { index: Schema.Number },
  Pressed: { index: Schema.Number },
  Activated: {},
  Toggled: { checked: Schema.Boolean },
  Configured: { accept: Schema.Boolean, disabled: Schema.Boolean }
})

const Harness = Native.component({
  name: "KitControlsHarness",
  model: Schema.Struct({
    selected: Schema.Number,
    checked: Schema.Boolean,
    accept: Schema.Boolean,
    disabled: Schema.Boolean,
    log: Schema.String
  }),
  message: Message
}).make({
  init: () => ({ selected: 0, checked: false, accept: true, disabled: false, log: "" }),
  update: {
    Picked: ($, { index }) => $.evolve({ selected: () => index }),
    Pressed: ($, { index }) => $.evolve({ log: (log) => `${log}pressed ${index};` }),
    Activated: ($) => $.evolve({ log: (log) => `${log}activated;` }),
    Toggled: ($, { checked }) => $.evolve({ checked: () => checked }),
    Configured: ($, { accept, disabled }) => $.evolve({ accept: () => accept, disabled: () => disabled })
  },
  view: (h, model) =>
    h.view.children(
      WindowDragArea(h).children(
        Glass(h, { props: { cornerRadius: 12, tint: "black", material: "hudWindow" } }).children(
          SFSymbol(h, {
            props: { name: "tray", size: 17, weight: "medium", accessibilityLabel: "Inbox" },
            fallback: h.text.children("tray")
          })
        )
      ),
      Segmented(h, {
        props: { segments: ["All", { label: "Done", symbol: "checkmark" }], selected: model.selected },
        onChange: ({ index }) => model.accept ? Message.Picked({ index }) : undefined
      }),
      Segmented(h, {
        props: { segments: ["Back", "Forward"], momentary: true, size: "small" },
        onActivate: ({ index }) => Message.Pressed({ index })
      }),
      Button(h, {
        props: { symbol: "plus", bezel: "plain", tint: "red", disabled: model.disabled, accessibilityLabel: "Add" },
        onActivate: Message.Activated(),
        fallback: h.text.children("+")
      }),
      Progress(h, { props: { value: 1.5, shape: "circle", tint: "blue" } }),
      Switch(h, {
        props: { checked: model.checked, appearance: "checkbox", iosBackgroundColor: "red" },
        onToggle: ({ checked }) => model.accept ? Message.Toggled({ checked }) : undefined
      }),
      h.text.children(model.log)
    )
})

const mount = (os: "ios" | "android" | "macos") =>
  FakeFabric.mount((container) => Renderer.mount(Harness, {}, container), { os, color })

describe("@effect/ui-native/kit controls", () => {
  it("map props to the hosted views on macOS", async () => {
    const { close, find, printed } = await mount("macos")
    assert.strictEqual(
      printed(),
      "<RCTView><EffectUIWindowDrag><EffectUIGlass><EffectUISymbol></></></>" +
        "<EffectUISegmented></><EffectUISegmented></><EffectUIButton></>" +
        "<EffectUIProgress></><EffectUICheckbox></><RCTText></></>"
    )
    assert.deepStrictEqual(find(FakeFabric.byName("EffectUIGlass")).props, {
      cornerRadius: 12,
      tintColor: "processed black",
      material: "hudWindow"
    })
    assert.deepStrictEqual(find(FakeFabric.byName("EffectUISymbol")).props, {
      name: "tray",
      size: 17,
      weight: "medium",
      accessibilityLabel: "Inbox"
    })
    assert.deepStrictEqual(find(FakeFabric.byName("EffectUIButton")).props, {
      symbol: "plus",
      bezel: "plain",
      tintColor: "processed red",
      disabled: false,
      accessibilityLabel: "Add",
      onActivate: true
    })
    assert.deepStrictEqual(find(FakeFabric.byName("EffectUIProgress")).props, {
      value: 1,
      shape: "circle",
      tintColor: "processed blue"
    })
    assert.deepStrictEqual(find(FakeFabric.byName("EffectUICheckbox")).props, {
      accessibilityRole: "checkbox",
      alignSelf: "flex-start",
      value: false,
      disabled: false,
      onChange: true
    })
    await close()
  })

  it("Segmented sends changes and activations, and restores a rejected change", async () => {
    const { close, fabric, printed, root, settle } = await mount("ios")
    const [tabs, buttons] = fabric.committed()[0]!.children.filter(FakeFabric.byName("EffectUISegmented"))
    assert.deepStrictEqual(tabs!.props, {
      segments: ["All", { label: "Done", symbol: "checkmark" }],
      selected: 0,
      onChange: true
    })
    assert.deepStrictEqual(buttons!.props, {
      segments: ["Back", "Forward"],
      momentary: true,
      size: "small",
      onActivate: true
    })

    fabric.emit(tabs!, "topHostedEvent", { name: "change", payload: { index: 1 } })
    await settle()
    await tick()
    assert.strictEqual(fabric.committed()[0]!.children[1]!.props.selected, 1)
    assert.deepStrictEqual(fabric.commands, [])

    fabric.emit(buttons!, "topHostedEvent", { name: "activate", payload: { index: 1 } })
    await settle()
    assert.include(printed(), "pressed 1;")

    root.send(Message.Configured({ accept: false, disabled: false }))
    await settle()
    fabric.emit(tabs!, "topHostedEvent", { name: "change", payload: { index: 0 } })
    await tick()
    assert.deepStrictEqual(fabric.commands, [[tabs!.tag, "setValue", [1]]])
    await close()
  })

  it("Button sends activate unless disabled", async () => {
    const { close, fabric, find, printed, root, settle } = await mount("ios")
    const button = () => find(FakeFabric.byName("EffectUIButton"))
    fabric.emit(button(), "topHostedEvent", { name: "activate", payload: {} })
    await settle()
    assert.include(printed(), "activated;")

    root.send(Message.Configured({ accept: true, disabled: true }))
    await settle()
    assert.strictEqual(button().props.disabled, true)
    assert.isUndefined(button().props.onActivate)
    await close()
  })

  it("a macOS checkbox toggles through Switch and restores a rejected toggle", async () => {
    const { close, fabric, find, root, settle } = await mount("macos")
    const box = () => find(FakeFabric.byName("EffectUICheckbox"))
    const toggle = (value: boolean) => fabric.emit(box(), "topHostedEvent", { name: "change", payload: { value } })

    toggle(true)
    await settle()
    await tick()
    assert.strictEqual(box().props.value, true)
    assert.deepStrictEqual(fabric.commands, [])

    root.send(Message.Configured({ accept: false, disabled: false }))
    await settle()
    toggle(false)
    await tick()
    assert.deepStrictEqual(fabric.commands, [[box().tag, "setValue", [true]]])
    await close()
  })

  it("falls back to plain and core views on Android, and a switch on iOS", async () => {
    const android = await mount("android")
    assert.strictEqual(
      android.printed(),
      "<RCTView><RCTView><RCTView><RCTView><RCTText>tray</></></></>" +
        "<RCTView></><RCTView></><RCTView><RCTText>+</></>" +
        "<AndroidProgressBar></><AndroidSwitch></><RCTText></></>"
    )
    const glass = android.fabric.committed()[0]!.children[0]!.children[0]!
    assert.deepInclude(glass.props, { borderRadius: 12, overflow: "hidden" })
    assert.deepInclude(android.find(FakeFabric.byName("AndroidProgressBar")).props, {
      styleAttr: "Horizontal",
      indeterminate: false,
      progress: 1,
      color: "processed blue"
    })
    await android.close()

    const ios = await mount("ios")
    assert.include(ios.printed(), "<RCTView><EffectUIGlass>")
    assert.include(ios.printed(), "<RCTSwitch></>")
    await ios.close()
  })

  it("binds animations in a Button's fallback only on Android", async () => {
    const FadedButton = Native.component({
      name: "FadedButton",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({ Noop: {} })
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $ },
      view: (h) =>
        Button(h, {
          props: { symbol: "plus", accessibilityLabel: "Add" },
          fallback: pipe(h.view, Animation.style({ opacity: 0.5 }))
        })
    })
    const bound = async (os: string) => {
      const animated = FakeAnimated.make()
      const views: Array<number> = []
      const module = {
        ...animated.module,
        connectAnimatedNodeToView: (node: number, view: number) => {
          views.push(view)
          animated.module.connectAnimatedNodeToView(node, view)
        }
      }
      const { close, settle } = await FakeFabric.mount(
        (container) => Renderer.mount(FadedButton, {}, container),
        { os, module: (name) => name.startsWith("NativeAnimated") ? module : undefined }
      )
      await settle()
      await close()
      return views.length
    }
    assert.strictEqual(await bound("android"), 1)
    assert.strictEqual(await bound("ios"), 0)
  })
})
