import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Popover, PopoverTrigger } from "effect/ui/kit"

const Message = UiSchema.TaggedEnum({
  RequestedOpen: { triggerId: Schema.NullOr(Schema.String) },
  RequestedClose: {}
})

// Detached triggers A, B and C, then a non-modal popover portaled after them.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ active: Schema.NullOr(Schema.String) }),
  message: Message
}).make({
  init: () => ({ active: null }),
  update: {
    RequestedOpen: ($, { triggerId }) => $.evolve({ active: triggerId }),
    RequestedClose: ($) => $.evolve({ active: null })
  },
  view: (h, model) =>
    h.div(
      ...["a", "b", "c"].map((id) =>
        PopoverTrigger(h, {
          element: h.button.attr("id", id),
          props: { open: model.active === id, popupId: "popup" }
        }).children(id.toUpperCase())
      ),
      Popover(h, {
        props: {
          id: "popup",
          open: model.active !== null,
          triggerId: model.active
        },
        onEmit: {
          RequestedOpen: ({ triggerId }) => Message.RequestedOpen({ triggerId }),
          RequestedClose: () => Message.RequestedClose(),
          Settled: () => undefined
        },
        view: (popover) =>
          h.div(
            popover.portal(h.div)?.children(
              popover.positioner(h.div).children(
                popover.popup(h.div).children(
                  popover.title(h.h2).children("Popup"),
                  popover.close(h.button.attr("id", "close")).children("Close")
                )
              )
            )
          )
      })
    )
})

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.launch,
  Effect.runFork
)
