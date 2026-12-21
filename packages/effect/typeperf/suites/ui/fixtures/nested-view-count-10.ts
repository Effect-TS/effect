// Measures nested views with ten distinct message types to prevent relation-cache masking.
import { Effect, Schema } from "effect"
import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"

Effect.void

const Message0 = UiSchema.TaggedEnum({
  ClickedRow0: { id: Schema.String },
  ChangedQuery0: { query: Schema.String },
  ToggledSidebar0: {},
  Submitted0: {}
})
type Message0 = typeof Message0.Type

const Model0 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon0 = (h: Html.H<Message0>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon0").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card0 = <C extends View.Children<Message0>>(h: Html.H<Message0>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon0(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field0 = <C extends View.Children<Message0>>(h: Html.H<Message0>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard0 = Html.component({
  name: "Dashboard0",
  model: Model0,
  message: Message0
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow0: ($) => $.model,
    ChangedQuery0: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar0: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted0: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message0.ToggledSidebar0()).children(
          icon0(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard0"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon0(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card0(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message0.Submitted0(), { preventDefault: true }).children(
              Field0(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message0.ChangedQuery0({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon0(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card0(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message0.ClickedRow0({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon0(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card0(h, {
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

const Message1 = UiSchema.TaggedEnum({
  ClickedRow1: { id: Schema.String },
  ChangedQuery1: { query: Schema.String },
  ToggledSidebar1: {},
  Submitted1: {}
})
type Message1 = typeof Message1.Type

const Model1 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon1 = (h: Html.H<Message1>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon1").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card1 = <C extends View.Children<Message1>>(h: Html.H<Message1>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon1(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field1 = <C extends View.Children<Message1>>(h: Html.H<Message1>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard1 = Html.component({
  name: "Dashboard1",
  model: Model1,
  message: Message1
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow1: ($) => $.model,
    ChangedQuery1: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar1: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted1: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message1.ToggledSidebar1()).children(
          icon1(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard1"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon1(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card1(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message1.Submitted1(), { preventDefault: true }).children(
              Field1(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message1.ChangedQuery1({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon1(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card1(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message1.ClickedRow1({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon1(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card1(h, {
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

const Message2 = UiSchema.TaggedEnum({
  ClickedRow2: { id: Schema.String },
  ChangedQuery2: { query: Schema.String },
  ToggledSidebar2: {},
  Submitted2: {}
})
type Message2 = typeof Message2.Type

const Model2 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon2 = (h: Html.H<Message2>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon2").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card2 = <C extends View.Children<Message2>>(h: Html.H<Message2>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon2(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field2 = <C extends View.Children<Message2>>(h: Html.H<Message2>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard2 = Html.component({
  name: "Dashboard2",
  model: Model2,
  message: Message2
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow2: ($) => $.model,
    ChangedQuery2: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar2: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted2: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message2.ToggledSidebar2()).children(
          icon2(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard2"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon2(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card2(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message2.Submitted2(), { preventDefault: true }).children(
              Field2(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message2.ChangedQuery2({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon2(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card2(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message2.ClickedRow2({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon2(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card2(h, {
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

const Message3 = UiSchema.TaggedEnum({
  ClickedRow3: { id: Schema.String },
  ChangedQuery3: { query: Schema.String },
  ToggledSidebar3: {},
  Submitted3: {}
})
type Message3 = typeof Message3.Type

const Model3 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon3 = (h: Html.H<Message3>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon3").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card3 = <C extends View.Children<Message3>>(h: Html.H<Message3>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon3(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field3 = <C extends View.Children<Message3>>(h: Html.H<Message3>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard3 = Html.component({
  name: "Dashboard3",
  model: Model3,
  message: Message3
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow3: ($) => $.model,
    ChangedQuery3: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar3: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted3: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message3.ToggledSidebar3()).children(
          icon3(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard3"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon3(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card3(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message3.Submitted3(), { preventDefault: true }).children(
              Field3(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message3.ChangedQuery3({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon3(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card3(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message3.ClickedRow3({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon3(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card3(h, {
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

const Message4 = UiSchema.TaggedEnum({
  ClickedRow4: { id: Schema.String },
  ChangedQuery4: { query: Schema.String },
  ToggledSidebar4: {},
  Submitted4: {}
})
type Message4 = typeof Message4.Type

const Model4 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon4 = (h: Html.H<Message4>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon4").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card4 = <C extends View.Children<Message4>>(h: Html.H<Message4>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon4(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field4 = <C extends View.Children<Message4>>(h: Html.H<Message4>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard4 = Html.component({
  name: "Dashboard4",
  model: Model4,
  message: Message4
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow4: ($) => $.model,
    ChangedQuery4: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar4: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted4: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message4.ToggledSidebar4()).children(
          icon4(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard4"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon4(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card4(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message4.Submitted4(), { preventDefault: true }).children(
              Field4(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message4.ChangedQuery4({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon4(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card4(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message4.ClickedRow4({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon4(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card4(h, {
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

const Message5 = UiSchema.TaggedEnum({
  ClickedRow5: { id: Schema.String },
  ChangedQuery5: { query: Schema.String },
  ToggledSidebar5: {},
  Submitted5: {}
})
type Message5 = typeof Message5.Type

const Model5 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon5 = (h: Html.H<Message5>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon5").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card5 = <C extends View.Children<Message5>>(h: Html.H<Message5>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon5(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field5 = <C extends View.Children<Message5>>(h: Html.H<Message5>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard5 = Html.component({
  name: "Dashboard5",
  model: Model5,
  message: Message5
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow5: ($) => $.model,
    ChangedQuery5: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar5: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted5: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message5.ToggledSidebar5()).children(
          icon5(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard5"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon5(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card5(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message5.Submitted5(), { preventDefault: true }).children(
              Field5(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message5.ChangedQuery5({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon5(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card5(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message5.ClickedRow5({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon5(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card5(h, {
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

const Message6 = UiSchema.TaggedEnum({
  ClickedRow6: { id: Schema.String },
  ChangedQuery6: { query: Schema.String },
  ToggledSidebar6: {},
  Submitted6: {}
})
type Message6 = typeof Message6.Type

const Model6 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon6 = (h: Html.H<Message6>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon6").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card6 = <C extends View.Children<Message6>>(h: Html.H<Message6>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon6(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field6 = <C extends View.Children<Message6>>(h: Html.H<Message6>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard6 = Html.component({
  name: "Dashboard6",
  model: Model6,
  message: Message6
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow6: ($) => $.model,
    ChangedQuery6: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar6: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted6: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message6.ToggledSidebar6()).children(
          icon6(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard6"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon6(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card6(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message6.Submitted6(), { preventDefault: true }).children(
              Field6(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message6.ChangedQuery6({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon6(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card6(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message6.ClickedRow6({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon6(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card6(h, {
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

const Message7 = UiSchema.TaggedEnum({
  ClickedRow7: { id: Schema.String },
  ChangedQuery7: { query: Schema.String },
  ToggledSidebar7: {},
  Submitted7: {}
})
type Message7 = typeof Message7.Type

const Model7 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon7 = (h: Html.H<Message7>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon7").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card7 = <C extends View.Children<Message7>>(h: Html.H<Message7>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon7(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field7 = <C extends View.Children<Message7>>(h: Html.H<Message7>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard7 = Html.component({
  name: "Dashboard7",
  model: Model7,
  message: Message7
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow7: ($) => $.model,
    ChangedQuery7: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar7: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted7: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message7.ToggledSidebar7()).children(
          icon7(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard7"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon7(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card7(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message7.Submitted7(), { preventDefault: true }).children(
              Field7(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message7.ChangedQuery7({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon7(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card7(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message7.ClickedRow7({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon7(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card7(h, {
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

const Message8 = UiSchema.TaggedEnum({
  ClickedRow8: { id: Schema.String },
  ChangedQuery8: { query: Schema.String },
  ToggledSidebar8: {},
  Submitted8: {}
})
type Message8 = typeof Message8.Type

const Model8 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon8 = (h: Html.H<Message8>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon8").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card8 = <C extends View.Children<Message8>>(h: Html.H<Message8>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon8(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field8 = <C extends View.Children<Message8>>(h: Html.H<Message8>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard8 = Html.component({
  name: "Dashboard8",
  model: Model8,
  message: Message8
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow8: ($) => $.model,
    ChangedQuery8: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar8: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted8: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message8.ToggledSidebar8()).children(
          icon8(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard8"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon8(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card8(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message8.Submitted8(), { preventDefault: true }).children(
              Field8(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message8.ChangedQuery8({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon8(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card8(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message8.ClickedRow8({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon8(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card8(h, {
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

const Message9 = UiSchema.TaggedEnum({
  ClickedRow9: { id: Schema.String },
  ChangedQuery9: { query: Schema.String },
  ToggledSidebar9: {},
  Submitted9: {}
})
type Message9 = typeof Message9.Type

const Model9 = Schema.Struct({
  query: Schema.String,
  sidebar: Schema.Boolean,
  rows: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, total: Schema.Number }))
})

const icon9 = (h: Html.H<Message9>, d: string) =>
  h.svg.attr("viewBox", "0 0 24 24").class("icon9").children(
    h.path.attr("d", d).attr("fill", "currentColor")
  )

const Card9 = <C extends View.Children<Message9>>(h: Html.H<Message9>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.header.class("card-header").children(h.h2(options.title), icon9(h, "M0 0h24v24H0z")),
    h.div.class("card-body").children(options.children)
  )

const Field9 = <C extends View.Children<Message9>>(h: Html.H<Message9>, options: {
  readonly label: string
  readonly children: C
}) => h.label.class("field").children(h.span(options.label), h.div.class("control").children(options.children))

export const Dashboard9 = Html.component({
  name: "Dashboard9",
  model: Model9,
  message: Message9
}).make({
  init: () => ({ query: "", sidebar: true, rows: [] }),
  update: {
    ClickedRow9: ($) => $.model,
    ChangedQuery9: ($, { query }) => $.evolve({ query: () => query }),
    ToggledSidebar9: ($) => $.evolve({ sidebar: (open) => !open }),
    Submitted9: ($) => $.model
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header.class("topbar").children(
        h.button.class("menu").attr("aria-label", "Menu").on("click", Message9.ToggledSidebar9()).children(
          icon9(h, "M3 6h18M3 12h18M3 18h18")
        ),
        h.h1("Dashboard9"),
        h.nav.class("tabs").children(
          h.a.attr("href", "/").children("Home"),
          h.a.attr("href", "/reports").children("Reports"),
          h.a.attr("href", "/settings").children("Settings")
        )
      ),
      model.sidebar && h.aside.class("sidebar").children(
        h.ul.class("links").children(
          ["Inbox", "Sent", "Drafts", "Archive"].map((label) =>
            h.li.key(label).children(h.a.attr("href", `#${label}`).children(icon9(h, "M0 0"), label))
          )
        )
      ),
      h.main.class("content").children(
        Card9(h, {
          title: "Search",
          children: [
            h.form.on("submit", Message9.Submitted9(), { preventDefault: true }).children(
              Field9(h, {
                label: "Query",
                children: [
                  h.input.attr("type", "search").attr("placeholder", "Search").on(
                    "input",
                    ({ value }) => Message9.ChangedQuery9({ query: value })
                  ),
                  h.button.attr("type", "submit").children(icon9(h, "M10 10"), "Go")
                ]
              }),
              h.hr,
              h.p.class("hint").children("Type to filter ", h.strong(model.query), h.br)
            )
          ]
        }),
        Card9(h, {
          title: "Results",
          children: [
            h.table.class("results").children(
              h.thead(h.tr(h.th("Name"), h.th("Total"), h.th(""))),
              h.tbody(
                model.rows.map((row) =>
                  h.tr.key(row.id).on("click", Message9.ClickedRow9({ id: row.id })).children(
                    h.td(h.span.class("name").children(row.name)),
                    h.td.class("num").children(String(row.total)),
                    h.td(h.button.attr("aria-label", "Open").children(icon9(h, "M5 5")))
                  )
                )
              )
            ),
            model.rows.length === 0 && h.p.class("empty").children("No results")
          ]
        }),
        Card9(h, {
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
