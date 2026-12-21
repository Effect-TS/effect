// Ten distinct message types keep TypeScript from reusing one view's builder comparisons.
import { Effect } from "effect"
import type { Html } from "effect/ui/html"

Effect.void

export const Search = (h: Html.H<{ readonly _tag: "Search" }>) =>
  h.section.class("card").children(
    h.header(h.h2("Search")),
    h.form.on("submit", { _tag: "Search" }).children(
      h.label("Query", h.input.attr("type", "search")),
      h.button.attr("type", "submit").children("Go")
    )
  )

export const Results = (h: Html.H<{ readonly _tag: "Open" }>) =>
  h.section.class("card").children(
    h.table(
      h.thead(h.tr(h.th("Name"), h.th("Total"))),
      h.tbody(h.tr.on("click", { _tag: "Open" }).children(h.td(h.strong("Sales")), h.td("$100")))
    )
  )

export const Chart = (h: Html.H<{ readonly _tag: "Zoom" }>) =>
  h.section.class("card").children(
    h.figure(
      h.button.on("click", { _tag: "Zoom" }).children(
        h.svg.attr("viewBox", "0 0 24 24").children(h.path.attr("d", "M0 8L24 0"))
      ),
      h.figcaption("Traffic")
    )
  )

export const Profile = (h: Html.H<{ readonly _tag: "Edit" }>) =>
  h.section.class("card").children(
    h.header(h.img.attr("src", "/avatar.png"), h.h2("Profile")),
    h.button.on("click", { _tag: "Edit" }).children("Edit")
  )

export const Inbox = (h: Html.H<{ readonly _tag: "Read" }>) =>
  h.section.class("card").children(
    h.ul(h.li(h.button.on("click", { _tag: "Read" }).children(h.strong("New"), " message")))
  )

export const Summary = (h: Html.H<{ readonly _tag: "Refresh" }>) =>
  h.section.class("card").children(
    h.dl(h.dt("Sales"), h.dd("$100")),
    h.footer(h.button.on("click", { _tag: "Refresh" }).children("Refresh"))
  )

export const Settings = (h: Html.H<{ readonly _tag: "Toggle" }>) =>
  h.section.class("card").children(
    h.fieldset(
      h.legend("Settings"),
      h.label(h.input.attr("type", "checkbox").on("change", { _tag: "Toggle" }), "Notifications")
    )
  )

export const Notes = (h: Html.H<{ readonly _tag: "Save" }>) =>
  h.section.class("card").children(
    h.form.on("submit", { _tag: "Save" }).children(h.label("Draft", h.textarea), h.button("Save"))
  )

export const Help = (h: Html.H<{ readonly _tag: "Close" }>) =>
  h.section.class("card").children(
    h.aside(h.p("Contact", h.br, h.a.attr("href", "/support").children("Support"))),
    h.button.on("click", { _tag: "Close" }).children("Close")
  )

export const Account = (h: Html.H<{ readonly _tag: "SignOut" }>) =>
  h.section.class("card").children(
    h.nav(
      h.a.attr("href", "/profile").children("Profile"),
      h.button.on("click", { _tag: "SignOut" }).children("Sign out")
    )
  )
