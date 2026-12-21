// Measures nested HTML, void, and SVG builders passed through view helpers.
import { Effect, Schema } from "effect"
import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"

Effect.void

const Message = UiSchema.TaggedEnum({
  ClickedRow: { id: Schema.String },
  ChangedQuery: { query: Schema.String },
  ToggledSidebar: {},
  Submitted: {}
})
type Message = typeof Message.Type

const Model = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon = (h: Html.H<Message>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card = <C extends View.Children<Message>>(h: Html.H<Message>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field = <C extends View.Children<Message>>(h: Html.H<Message>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard = Html.component({
  name: "Dashboard",
  model: Model,
  message: Message
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow: ($) => $.model,
    ChangedQuery: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message.ToggledSidebar()).children(
          icon(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message.Submitted(), { preventDefault: true }).children(
              Field(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message.ChangedQuery({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message.ClickedRow({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card(h, {
          title: "Summary",
          children: [
            h.dl.children(
              h.dt("Rows"),
              h.dd(String(model.rows.length)),
              h.dt("Query"),
              h.dd(model.query || "(none)")
            ),
            h.footer.class("card-footer").children(
              h.small("Updated just now"),
              h.img.attr("src", "/logo.svg").attr("alt", "")
            )
          ]
        })
      )
    )
})
