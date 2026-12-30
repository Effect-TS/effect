import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlScheduler } from "effect/ui/html"
import { Dialog, Select } from "effect/ui/kit"

const items = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry" }
]

const search = new URLSearchParams(location.search)

const Message = UiSchema.TaggedEnum({
  Submitted: {},
  RequestedOpen: {},
  Opened: {},
  RequestedClose: {}
})

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ decline: Schema.Boolean }),
  model: Schema.Struct({ open: Schema.Boolean, events: Schema.Array(Schema.String) }),
  message: Message
}).make({
  init: () => ({ open: false, events: [] }),
  update: {
    Submitted: ($) => $.evolve({ events: [...$.model.events, "submit"] }),
    RequestedOpen: ($) => $.evolve({ open: !$.props.decline, events: [...$.model.events, "open"] }),
    Opened: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false, events: [...$.model.events, "close"] })
  },
  view: (h, model) =>
    Select(h, {
      props: {
        open: model.open,
        items,
        id: "trigger",
        modal: !search.has("label")
      },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        // With ?dialog, a pick opens a dialog on the page outside the shadow root.
        Picked: () => {
          document.getElementById("pick")?.click()
        },
        Settled: () => undefined
      },
      view: (select) => {
        const control = [
          select.trigger(h.button).children(select.value(h.span)),
          select.positioner(h.div).children(
            select.popup(h.div.class("popup")).children(
              ...items.map(({ label, value }) =>
                select.item({ element: h.div, value }).children(
                  select.itemText(h.div).children(label)
                )
              )
            )
          )
        ]
        return h.form.attr("data-events", model.events.join(" "))
          .on("submit", Message.Submitted(), { preventDefault: true })
          .children(
            h.input.attr("id", "field"),
            search.has("label") && h.label.attrs({ for: "trigger", tabindex: "0" }).children(h.a.children("Label")),
            ...(search.has("wrap") ? [h.label("Label", ...control)] : control),
            h.button.attrs({ id: "open", type: "button" }).on("click", Message.Opened())
              .children("Open")
          )
      }
    })
})

const scrollItems = Array.from({ length: 80 }, (_, i) => ({ value: "item-" + i, label: "Item " + i }))

// Use divs for the list and arrows to exercise same-tag sibling matching.
const ScrollPage = Html.component({
  name: "ScrollPage",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ open: false }),
  update: {
    Submitted: ($) => $.model,
    RequestedOpen: () => ({ open: true }),
    Opened: () => ({ open: true }),
    RequestedClose: () => ({ open: false })
  },
  view: (h, model) =>
    Select(h, {
      props: { open: model.open, value: "item-60", items: scrollItems, id: "trigger" },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        Picked: () => undefined,
        Settled: () => undefined
      },
      view: (select) =>
        h.div.class(
          "scroll" + (search.has("aligned") ? " aligned" : "") + (search.has("edge") ? " edge" : "")
        ).attr("dir", search.has("rtl") ? "rtl" : "ltr").children(
          select.trigger(h.button).children(select.value(h.span)),
          select.positioner(h.div.class("positioner")).children(
            select.popup(h.div.class("popup")).children(
              select.scrollUpArrow({ element: h.div })?.children("▲"),
              select.list(h.div.class("list")).children(
                ...scrollItems.map(({ label, value }) =>
                  select.item({ element: h.div, value }).children(
                    select.itemText(h.div).children(label)
                  )
                )
              ),
              select.scrollDownArrow({ element: h.div })?.children("▼"),
              h.div.attr("id", "footer").children("Footer")
            )
          )
        )
    })
})

const root = document.getElementById("root")!

const DialogMessage = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean } })
const DialogPage = Html.component({
  name: "DialogPage",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: DialogMessage
}).make({
  init: () => ({ open: false }),
  update: { Toggled: (_, { open }) => ({ open }) },
  view: (h, model) =>
    h.div(
      h.button.attrs({ id: "pick", hidden: "" }).on("click", DialogMessage.Toggled({ open: true })),
      Dialog(h, {
        props: { open: model.open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => DialogMessage.Toggled({ open: false }),
          Settled: () => undefined
        },
        view: (dialog) =>
          h.div(
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(dialog.close(h.button.attr("id", "close")).children("Close"))
            )
          )
      })
    )
})

if (search.has("dialog")) {
  BrowserHost.mount(DialogPage, {}, document.body.appendChild(document.createElement("div"))).pipe(
    Layer.provide(HtmlScheduler.layer({ budget: "1 second" })),
    Layer.launch,
    Effect.runFork
  )
}

;(search.has("scroll")
  ? BrowserHost.mount(ScrollPage, {}, root)
  : BrowserHost.mount(
    Page,
    { decline: search.has("decline") },
    search.has("shadow")
      ? root.attachShadow({ mode: "open" }).appendChild(
        document.createElement("div")
      )
      : root
  )).pipe(
    // An unbundled dev build can outrun the default 5ms budget and defer the
    // open past the press. A long budget opens it within the mousedown, as a
    // production build does.
    Layer.provide(HtmlScheduler.layer({ budget: "1 second" })),
    Layer.launch,
    Effect.runFork
  )
