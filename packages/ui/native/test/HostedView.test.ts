import * as Native from "@effect/ui-native/Native"
import * as Schema from "effect/Schema"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { assert, describe, it } from "vitest"
import * as FakeFabric from "./utils/FakeFabric.ts"

const Checkbox = Native.hostedView<
  { readonly checked: boolean },
  { readonly change: { readonly checked: boolean } }
> // Named like a built-in element, which it mustn't replace.
("text")

const Message = UiSchema.TaggedEnum({ Changed: { checked: Schema.Boolean } })

const Harness = Native.component({
  name: "HostedHarness",
  model: Schema.Boolean,
  message: Message
}).make({
  init: () => false,
  update: { Changed: (_, { checked }) => checked },
  view: (h, checked) =>
    h.view.children(
      Checkbox(h)
        .prop("checked", checked)
        .style({ padding: 4 })
        .on("change", (event) => Message.Changed(event))
        .children(h.text.children(String(checked)))
    )
})

describe("Native.hostedView", () => {
  it("renders the registered view by name and fires its events by name", async () => {
    const { close, fabric, find, printed, settle } = await FakeFabric.mount(
      (container) => Renderer.mount(Harness, {}, container),
      { os: "ios" }
    )
    const node = () => find(FakeFabric.byName("text"))
    assert.strictEqual(node().props.checked, false)
    assert.strictEqual(node().props.padding, 4)
    assert.strictEqual(printed(), "<RCTView><text><RCTText>false</></></>")

    fabric.emit(node(), "topHostedEvent", { name: "change", payload: { checked: true } })
    await settle()
    assert.strictEqual(node().props.checked, true)
    assert.strictEqual(printed(), "<RCTView><text><RCTText>true</></></>")
    await close()
  })
})
