import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Dialog, Drawer } from "effect/ui/kit"

const search = new URLSearchParams(location.search)
const Modal = search.has("drawer") ? Drawer : Dialog
const Message = UiSchema.TaggedEnum({ RequestedClose: {}, MadeModal: {} })

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ open: Schema.Boolean, modal: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ open: true, modal: !search.has("trapFocus") }),
  update: {
    RequestedClose: ($) => $.evolve({ open: false }),
    MadeModal: ($) => $.evolve({ modal: true })
  },
  view: (h, model) =>
    Modal(h, {
      props: {
        open: model.open,
        holdExit: search.has("holdExit"),
        disablePointerDismissal: search.has("disablePointerDismissal"),
        modal: model.modal || "trap-focus"
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.RequestedClose(),
        Settled: () => undefined,
        Snapped: () => undefined
      },
      view: (dialog) =>
        search.has("backdrop")
          // A full-page backdrop holding a decorative child and a viewport over
          // its right half, with nothing focusable around the portal: a press
          // outside the popup would focus the body.
          ? h.div(
            dialog.portal(h.div)?.children(
              dialog.backdrop(
                h.div.attr("style", "position:fixed;inset:0").children(
                  h.div.attr("style", "position:absolute;inset:0;background:#0003"),
                  dialog.viewport(
                    h.div.attr("style", "position:fixed;inset:0 0 0 50%;display:grid;place-items:center")
                  ).children(
                    dialog.popup(h.div.attr("style", "width:200px")).children(h.input, h.input)
                  )
                )
              ),
              // A consumer's control in a closed shadow root, beside the popup.
              h.el("closed-field").attr("style", "display:block;position:fixed;left:20px;bottom:20px")
            )
          )
          : h.div(
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(
                h.input,
                // Preserve the check's iframes across renders in a shadow root.
                h.div,
                h.button.on("click", Message.MadeModal())
              )
            )
          )
    })
})

customElements.define(
  "closed-field",
  class extends HTMLElement {
    connectedCallback() {
      this.attachShadow({ mode: "closed" }).append(document.createElement("input"))
    }
  }
)

const root = document.getElementById("root")!
const mode = search.get("shadow")
// The check reaches a closed root through this global.
const shadow = mode === null ? undefined : root.attachShadow({
  mode: mode === "closed" ? "closed" : "open"
})
Object.assign(globalThis, { shadow })

if (search.has("blur")) {
  const trigger = document.body.appendChild(document.createElement("button"))
  trigger.focus()
  trigger.addEventListener("blur", () => {
    const button = document.createElement("button")
    button.textContent = "Added on blur"
    document.body.append(button, document.createElement("iframe"))
  }, { once: true })
}

BrowserHost.mount(
  Page,
  {},
  shadow?.appendChild(document.createElement("div")) ?? root
).pipe(Layer.launch, Effect.runFork)
