import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Popover, PopoverTrigger, ToastProvider } from "effect/ui/kit"

const search = new URLSearchParams(location.search)
// The page's elements in order, such as `?order=a,popup,b`.
const order = (search.get("order") ?? "a,b,c,popup").split(",")
// What the popup holds after its Close button, such as `?inner=shadow`.
const inner = search.get("inner")
// With `?inplace`, the portal is drawn in place, where script keeps Tab order.
const topLayer = !search.has("inplace")
// With `?toast`, a toast viewport kept on top covers the whole window.
const toast = search.has("toast")
// With `?modal`, the popover is modal.
// With `?keep`, the portal stays mounted while closed.
// With `?hold`, the owner keeps the popover open on a close request. The
// check counts the requests through this global.
const requests = { close: 0 }
Object.assign(globalThis, { requests })

const Message = UiSchema.TaggedEnum({
  RequestedOpen: { triggerId: Schema.NullOr(Schema.String) },
  RequestedClose: {}
})

// Detached triggers and a non-modal popover, by default A, B and C, then the
// popover's portal.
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
  view: (h, model) => {
    const page = h.div(...order.map((id) =>
      id === "shadow"
        // A button in a closed shadow root, which script can't list.
        ? h.el("shadow-button").attr("id", id)
        : id === "details"
        // Chromium's Tab reaches a `<details>` without a summary, but script
        // can't focus it.
        ? h.details.attr("id", id).children(h.div.children("Details"))
        : id !== "popup"
        ? PopoverTrigger(h, {
          element: h.button.attr("id", id),
          props: { open: model.active === id, popupId: "popup" }
        }).children(id.toUpperCase())
        : Popover(h, {
          props: {
            id: "popup",
            open: model.active !== null,
            triggerId: model.active,
            topLayer,
            keepMounted: search.has("keep"),
            modal: search.has("modal")
          },
          onEmit: {
            RequestedOpen: ({ triggerId }) => Message.RequestedOpen({ triggerId }),
            RequestedClose: () => {
              requests.close++
              return search.has("hold") ? undefined : Message.RequestedClose()
            },
            Settled: () => undefined
          },
          view: (popover) =>
            h.div(
              popover.portal(h.div)?.children(
                popover.positioner(h.div).children(
                  popover.popup(h.div).children(
                    popover.title(h.h2).children("Popup"),
                    popover.close(h.button.attr("id", "close")).children("Close"),
                    inner === "shadow"
                      ? h.el("shadow-button").attr("id", "inner")
                      : inner === "details"
                      ? h.details.attr("id", "inner").children(h.div.children("Details"))
                      : null
                  )
                )
              )
            )
        })
    ))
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

customElements.define(
  "shadow-button",
  class extends HTMLElement {
    connectedCallback() {
      this.attachShadow({ mode: "closed" }).append(document.createElement("button"))
    }
  }
)

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.launch,
  Effect.runFork
)
