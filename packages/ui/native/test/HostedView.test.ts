import * as Native from "@effect/ui-native/Native"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { describe, it } from "vitest"
import * as FakeFabric from "./utils/FakeFabric.ts"

// Named like a built-in element, which it mustn't replace.
const Checkbox = Native.hostedView<
  { readonly checked: boolean },
  { readonly change: { readonly checked: boolean } }
>("text")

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
    Assert.strictEquals(node().props.checked, false)
    Assert.strictEquals(node().props.padding, 4)
    Assert.strictEquals(printed(), "<RCTView><text><RCTText>false</></></>")

    fabric.emit(node(), "topHostedEvent", { name: "change", payload: { checked: true } })
    await settle()
    Assert.strictEquals(node().props.checked, true)
    Assert.strictEquals(printed(), "<RCTView><text><RCTText>true</></></>")
    await close()
  })
})
