import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlScheduler } from "effect/ui/html"
import { Combobox, Dialog, Menu } from "effect/ui/kit"

const items = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" }
]

const Message = UiSchema.TaggedEnum({
  Toggled: {
    which: Schema.Literals(["menu", "combobox", "dialog"]),
    open: Schema.Boolean
  },
  OpenedMenu: {},
  Highlighted: { value: Schema.NullOr(Schema.String) }
})
const toggle = (which: "menu" | "combobox" | "dialog") => ({
  RequestedOpen: () => Message.Toggled({ which, open: true }),
  RequestedClose: () => Message.Toggled({ which, open: false })
})
const ignored = () => undefined

const search = new URLSearchParams(location.search)
const field = search.has("field")
const check = search.has("check")

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ decline: Schema.Boolean }),
  model: Schema.Struct({
    menu: Schema.Boolean,
    combobox: Schema.Boolean,
    dialog: Schema.Boolean,
    highlighted: Schema.NullOr(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({
    menu: false,
    combobox: false,
    dialog: false,
    highlighted: null
  }),
  update: {
    Toggled: ($, { open, which }) => $.evolve({ [which]: open && !$.props.decline }),
    OpenedMenu: ($) => $.evolve({ menu: true }),
    Highlighted: ($, { value }) => $.evolve({ highlighted: value })
  },
  view: (h, model) =>
    h.div(
      Menu(h, {
        props: { open: model.menu, items },
        onEmit: {
          ...toggle("menu"),
          Picked: () => Message.Toggled({ which: "dialog", open: true }),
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
        props: { open: model.dialog },
        onEmit: { ...toggle("dialog"), Settled: ignored },
        view: (dialog) =>
          h.div(
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(
                field
                  ? h.input.attr("id", "first")
                  : check
                  ? dialog.initialFocus(
                    h.input.attr("type", "checkbox").attr("id", "first")
                  )
                  : h.button.attr("id", "first").children("First"),
                dialog.close(h.button.attr("id", "close")).children("Close")
              )
            )
          )
      }),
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
      }),
      h.output.attr("id", "highlighted").children(String(model.highlighted)),
      h.button.attr("id", "open-menu").on("click", Message.OpenedMenu())
        .children("Open menu")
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
