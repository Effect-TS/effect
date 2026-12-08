import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"

const ItemMessage = UiSchema.TaggedEnum({ Clicked: {} })
const ItemEvents = UiSchema.TaggedEnum({
  Pressed: { id: Schema.String, clicks: Schema.Number }
})

// The Item keeps the id it was created with in its Model. A Model that moved
// to another key shows, and emits, the wrong id.
const makeItem = (name: string) =>
  Html.component({
    name,
    props: Schema.Struct({ id: Schema.String }),
    model: Schema.Struct({ id: Schema.String, clicks: Schema.Number }),
    message: ItemMessage,
    events: ItemEvents
  }).make({
    init: ($) => ({ id: $.props.id, clicks: 0 }),
    update: ($) => {
      const clicks = $.model.clicks + 1
      return $.evolve({ clicks }).emit(
        ItemEvents.Pressed({ id: $.model.id, clicks })
      )
    },
    view: (h, model) =>
      h.span
        .class("item")
        .attr("data-prop", h.props.id)
        .attr("data-model", model.id)
        .attr("data-clicks", String(model.clicks))
        .children(
          h.button.class("child").on("click", ItemMessage.Clicked()).children(
            `${model.id} x${model.clicks}`
          )
        )
  })

// One Item per row of each list, so their paths differ.
const RowItem = makeItem("RowItem")
const BareItem = makeItem("BareItem")

const Entry = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  // The key of the row whose `onEmit` wrapped the event, and its click count.
  via: Schema.String,
  clicks: Schema.Number
})

const Item = Schema.Struct({ id: Schema.String, extra: Schema.Boolean })

const Message = UiSchema.TaggedEnum({
  Set: { items: Schema.Array(Item) },
  ClickedPlain: { id: Schema.String },
  ClickedExtra: { id: Schema.String },
  ClickedRemove: { id: Schema.String },
  Pressed: Entry.fields
})

const Model = Schema.Struct({
  items: Schema.Array(Item),
  log: Schema.Array(Entry)
})

const entry = (kind: string, id: string) => ({ kind, id, via: "", clicks: 0 })

const List = Html.component({
  name: "List",
  model: Model,
  message: Message
}).make({
  init: () => ({ items: [], log: [] }),
  update: {
    Set: ($, { items }) => $.evolve({ items }),
    ClickedPlain: ($, { id }) => $.evolve({ log: [...$.model.log, entry("plain", id)] }),
    ClickedExtra: ($, { id }) => $.evolve({ log: [...$.model.log, entry("extra", id)] }),
    ClickedRemove: ($, { id }) =>
      $.evolve({
        items: $.model.items.filter((item) => item.id !== id),
        log: [...$.model.log, entry("remove", id)]
      }),
    Pressed: ($, pressed) => $.evolve({ log: [...$.model.log, pressed] })
  },
  view: (h, model) =>
    h.main.children(
      // The shape the sync spike used: keyed rows of plain elements whose
      // buttons carry the row's id, one of them shown only for some rows,
      // plus a keyed child component in each row.
      h.ul.class("rows").children(
        model.items.map((item) =>
          h.li.key(item.id).attr("data-id", item.id).children(
            `Row ${item.id} `,
            item.extra &&
              h.button.class("extra").on("click", () => Message.ClickedExtra({ id: item.id })).children(
                "Extra"
              ),
            h.button.class("plain").on("click", Message.ClickedPlain({ id: item.id })).children("Plain"),
            RowItem(h, {
              key: item.id,
              props: { id: item.id },
              onEmit: (event) => Message.Pressed({ kind: "row", id: event.id, via: item.id, clicks: event.clicks })
            }),
            h.button.class("remove").on("click", Message.ClickedRemove({ id: item.id })).children("Remove")
          )
        )
      ),
      // Keyed child components straight in the list.
      h.div.class("bare").children(
        model.items.map((item) =>
          BareItem(h, {
            key: item.id,
            props: { id: item.id },
            onEmit: (event) => Message.Pressed({ kind: "bare", id: event.id, via: item.id, clicks: event.clicks })
          })
        )
      )
    )
})

Effect.runFork(
  Effect.gen(function*() {
    const root = yield* BrowserHost.mountEffect(
      List,
      {},
      document.getElementById("root")!
    )
    Object.assign(globalThis, {
      check: {
        model: () => root.model(),
        set: (items: ReadonlyArray<typeof Item.Type>) => root.send(Message.Set({ items }))
      }
    })
    document.body.setAttribute("data-ready", "")
    return yield* Effect.never
  }).pipe(Effect.scoped)
)
