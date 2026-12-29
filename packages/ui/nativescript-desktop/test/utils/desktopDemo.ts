import * as Schema from "effect/Schema"
import { Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

export const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 10))

export const DemoMsg = UiSchema.TaggedEnum({
  Increment: {},
  Draft: { value: Schema.String },
  OpenDialog: {},
  CloseDialog: {}
})

export const DesktopDemo = Html.component({
  name: "DesktopDemo",
  model: Schema.Struct({ count: Schema.Number, draft: Schema.String, dialogOpen: Schema.Boolean }),
  message: DemoMsg
}).make({
  init: () => ({ count: 0, draft: "hello", dialogOpen: false }),
  update: {
    Increment: ($) => $.evolve({ count: (c) => c + 1 }),
    Draft: ($, { value }) => $.evolve({ draft: value }),
    OpenDialog: ($) => $.evolve({ dialogOpen: true }),
    CloseDialog: ($) => $.evolve({ dialogOpen: false })
  },
  head: () => [Head.title("Desktop demo")],
  view: (h, model) =>
    h.div.class("p-4 flex flex-col gap-3").children(
      h.h1.class("text-xl font-bold").children(`Count: ${model.count}`),
      h.input
        .class("w-full")
        .value(model.draft)
        .attr("placeholder", "Type here")
        .on("input", (payload) => DemoMsg.Draft({ value: payload.value })),
      h.button
        .id("inc-btn")
        .class("px-4 py-2 rounded-lg")
        .on("click", DemoMsg.Increment())
        .children("Increment"),
      h.button
        .id("open-dlg-btn")
        .class("px-4 py-2 rounded-lg")
        .on("click", DemoMsg.OpenDialog())
        .children("Open Dialog"),
      h.dialog
        .attr("aria-label", "Draft")
        .open(model.dialogOpen)
        .on("cancel", DemoMsg.CloseDialog())
        .children(h.p(`Modal draft: ${model.draft}`))
    )
})
