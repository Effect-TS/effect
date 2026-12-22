import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"

const Message = UiSchema.TaggedEnum({
  SetSource: { source: Schema.NullOr(Schema.String) },
  SetUpper: { open: Schema.Boolean }
})

// With `?auto`, the upper popover is an auto popover, which light dismiss
// closes without a render.
const upperMode = new URLSearchParams(location.search).has("auto") ? "auto" : "manual"

const box = "position:fixed;inset:auto;left:300px;top:100px;width:200px;height:100px;margin:0"

// Buttons B and C, a popover shown from `source` and an upper popover shown
// from a button in it, over the same box.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ source: Schema.NullOr(Schema.String), upper: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ source: "b", upper: false }),
  update: {
    SetSource: ($, { source }) => $.evolve({ source }),
    SetUpper: ($, { open }) => $.evolve({ upper: open })
  },
  view: (h, model) =>
    h.div(
      h.button.attr("id", "b").children("B"),
      h.button.attr("id", "c").children("C"),
      h.button.attr("id", "to-c").on("click", Message.SetSource({ source: "c" })).children("To C"),
      h.button.attr("id", "clear").on("click", Message.SetSource({ source: null })).children("Clear"),
      h.button.attr("id", "upper-on").on("click", Message.SetUpper({ open: true })).children("Upper"),
      h.button.attr("id", "upper-off").on("click", Message.SetUpper({ open: false })).children("No upper"),
      h.div.attr("id", "lower").attr("style", box).popover("manual", true, { source: model.source ?? undefined })
        .children(h.button.attr("id", "inner").children("Inner")),
      h.div.attr("id", "upper").attr("style", box).popover(upperMode, model.upper, { source: "inner" })
        .children("Upper")
    )
})

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.launch,
  Effect.runFork
)
