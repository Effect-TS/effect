import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Popover, PopoverTrigger, ToastProvider } from "effect/ui/kit"

const search = new URLSearchParams(location.search)
// With `?toast`, a toast viewport kept on top covers the whole window.
const toast = search.has("toast")
// With `?hold`, the owner keeps the popover open on a close request.
const hold = search.has("hold")

const Message = UiSchema.TaggedEnum({
  RequestedOpen: { triggerId: Schema.NullOr(Schema.String) },
  RequestedClose: {}
})

// Detached triggers A, B and C, then a non-modal popover's portal.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ active: Schema.NullOr(Schema.String) }),
  message: Message
}).make({
  init: () => ({ active: null }),
  update: {
    RequestedOpen: ($, { triggerId }) => $.evolve({ active: triggerId }),
    RequestedClose: ($) => hold ? $.model : $.evolve({ active: null })
  },
  view: (h, model) => {
    const page = h.div(
      ...["a", "b", "c"].map((id) =>
        PopoverTrigger(h, {
          element: h.button.attr("id", id),
          props: { open: model.active === id, popupId: "popup" }
        }).children(id.toUpperCase())
      ),
      Popover(h, {
        props: { id: "popup", open: model.active !== null, triggerId: model.active },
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
    return toast
      ? ToastProvider(h, {
        view: (toastProvider) =>
          h.div(
            page,
            toastProvider.viewport(
              h.div.attr("id", "toasts").attr(
                "style",
                "inset:0;width:100vw;height:100vh;margin:0;border:0;padding:0;background:none"
              )
            )
          )
      })
      : page
  }
})

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.launch,
  Effect.runFork
)
