import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlKeyboard, HtmlSubscription } from "effect/ui/html"
import { Dialog, ScrollArea } from "effect/ui/kit"

const search = new URLSearchParams(location.search)
const scrollArea = search.has("scrollArea")
const Message = UiSchema.TaggedEnum({ Opened: {}, RequestedClose: {}, MadeModal: {} })

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ open: Schema.Boolean, modal: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ open: !scrollArea, modal: !search.has("trapFocus") }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    MadeModal: ($) => $.evolve({ modal: true })
  },
  view: (h, model) =>
    Dialog(h, {
      props: {
        open: model.open,
        holdExit: search.has("holdExit"),
        modal: model.modal || "trap-focus"
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.RequestedClose(),
        Settled: () => undefined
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
            scrollArea ? h.button.on("click", Message.Opened()).children("Open") : undefined,
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(
                scrollArea
                  ? ScrollArea(h, {
                    props: {},
                    view: (area) =>
                      area.root(h.div).children(
                        area.viewport(h.div.attr("style", "height:300px")).children(
                          area.content(h.div.attr("style", "--fg:#333")).children(
                            ...Array.from(
                              { length: 1000 },
                              () => h.div.attr("style", "color:var(--fg)").children("Row")
                            )
                          )
                        )
                      )
                  })
                  : undefined,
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

// Opened by a tap or a shortcut, with a field `initialFocus` can mark.
const Search = Html.component({
  name: "Search",
  props: Schema.Struct({}),
  model: Schema.Boolean,
  message: Message
}).make({
  init: () => false,
  update: {
    Opened: () => true,
    RequestedClose: () => false,
    MadeModal: ($) => $.model
  },
  view: (h, open) =>
    h.div(
      h.input.attr("id", "page"),
      h.button.attr("id", "open").on("click", Message.Opened()).children("Search"),
      Dialog(h, {
        props: {
          open,
          openMethod: search.has("touch") ? "touch" : undefined,
          topLayer: !search.has("inPlace")
        },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => Message.RequestedClose(),
          Settled: () => undefined
        },
        view: (dialog) => {
          const field = h.input.attr("id", "field")
          return h.div(
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(
                h.button.children("First"),
                search.has("marked") ? dialog.initialFocus(field) : field
              )
            )
          )
        }
      })
    ),
  subscriptions: () => [
    HtmlSubscription.onDocument(
      "keydown",
      HtmlKeyboard.shortcuts([{ key: "k", ctrl: true, whileTyping: true, message: Message.Opened() }]),
      { preventDefault: true }
    )
  ]
})

const into = shadow?.appendChild(document.createElement("div")) ?? root
const app = search.has("search") ? BrowserHost.mount(Search, {}, into) : BrowserHost.mount(Page, {}, into)
app.pipe(Layer.launch, Effect.runFork)
