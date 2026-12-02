import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlScheduler } from "effect/ui/html"
import { Combobox, ContextMenu, Dialog, Menu } from "effect/ui/kit"

const items = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" }
]

const Message = UiSchema.TaggedEnum({
  Toggled: {
    which: Schema.Literals(["menu", "combobox", "context"]),
    open: Schema.Boolean
  },
  Picked: { value: Schema.NullOr(Schema.String) },
  Highlighted: { value: Schema.NullOr(Schema.String) }
})
const toggle = (which: "menu" | "combobox" | "context") => ({
  RequestedOpen: () => Message.Toggled({ which, open: true }),
  RequestedClose: () => Message.Toggled({ which, open: false })
})
const ignored = () => undefined
const search = new URLSearchParams(location.search)

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ decline: Schema.Boolean }),
  model: Schema.Struct({
    menu: Schema.Boolean,
    combobox: Schema.Boolean,
    context: Schema.Boolean,
    picks: Schema.Number,
    picked: Schema.NullOr(Schema.String),
    highlighted: Schema.NullOr(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({ menu: false, combobox: false, context: false, picks: 0, picked: null, highlighted: null }),
  update: {
    Toggled: ($, { open, which }) => $.evolve({ [which]: open && !$.props.decline }),
    Picked: ($, { value }) => $.evolve({ picked: value, picks: $.model.picks + (value === null ? 0 : 1) }),
    Highlighted: ($, { value }) => $.evolve({ highlighted: value })
  },
  view: (h, model) =>
    h.div(
      // One context menu over two rows reuses its items for both.
      search.has("context") && ContextMenu(h, {
        key: "context",
        // Only the first pick returns focus to its row.
        props: { open: model.context, items, finalFocus: model.picks <= 1 },
        onEmit: {
          ...toggle("context"),
          Picked: ({ value }) => Message.Picked({ value }),
          Highlighted: ignored,
          Settled: ignored
        },
        view: (menu) =>
          h.div(
            menu.trigger(h.div).children(
              h.button.attr("id", "a").children("A"),
              h.button.attr("id", "b").children("B")
            ),
            menu.positioner(h.div).children(
              menu.popup(h.div.class("popup")).children(
                ...items.map(({ label, value }) => menu.item({ element: h.div, value }).children(label))
              )
            )
          )
      }),
      Menu(h, {
        props: { open: model.menu, items },
        onEmit: {
          ...toggle("menu"),
          // A pick opens a dialog, as an item such as "Rename…" does.
          Picked: ({ value }) => Message.Picked({ value }),
          Highlighted: ({ value }) => Message.Highlighted({ value }),
          RequestedQuery: ignored,
          Settled: ignored
        },
        view: (menu) =>
          h.div(
            menu.trigger({ element: h.button.attr("id", "menu") }).children(
              "Menu"
            ),
            menu.positioner(h.div).children(
              menu.popup(h.div.class("popup")).children(
                ...items.map(({ label, value }) => menu.item({ element: h.div, value }).children(label))
              )
            )
          )
      }),
      Dialog(h, {
        props: { open: model.picked !== null },
        onEmit: {
          RequestedOpen: ignored,
          RequestedClose: () => Message.Picked({ value: null }),
          Settled: ignored
        },
        view: (dialog) =>
          h.div(
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(
                model.picked === "apple"
                  ? h.input.attr("id", "name")
                  : search.has("check")
                  ? dialog.initialFocus(h.input.attrs({ type: "checkbox", id: "first" }))
                  : h.button.attr("id", "first").children("First"),
                dialog.close(h.button.attr("id", "close")).children("Close")
              )
            )
          )
      }),
      h.output.attr("id", "highlighted").children(String(model.highlighted)),
      Combobox(h, {
        props: {
          open: model.combobox,
          inputValue: "",
          value: null,
          items,
          inputInPopup: true
        },
        onEmit: {
          ...toggle("combobox"),
          Picked: ignored,
          RequestedInputValue: ignored,
          Highlighted: ignored,
          Settled: ignored
        },
        view: (combobox) =>
          h.div(
            combobox.trigger(h.button.attr("id", "combobox")).children(
              combobox.value(h.span)
            ),
            combobox.positioner(h.div).children(
              combobox.popup(h.div.class("popup")).children(
                combobox.input(h.input),
                combobox.list(h.div).children(
                  ...combobox.items.map(({ label, value }) => combobox.item({ element: h.div, value }).children(label))
                )
              )
            )
          )
      })
    )
})

BrowserHost.mount(
  Page,
  { decline: search.has("decline") },
  document.getElementById("root")!
).pipe(
  // Mount during mousedown, before the browser's default focus action.
  Layer.provide(HtmlScheduler.layer({ budget: "1 second" })),
  Layer.launch,
  Effect.runFork
)
