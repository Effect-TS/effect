import type { Session } from "#domain/session/Session"
import { LoggedInRoute } from "#routes"
import type { Html } from "effect/ui/html"

const NavLink = <M>(
  h: Html.H<M>,
  route: LoggedInRoute,
  tag: "Dashboard" | "Settings"
) => {
  const active = tag === route._tag
  return h.li.children(
    h.a
      .attr("href", LoggedInRoute[tag].href())
      .attr("aria-current", active ? "page" : undefined)
      .class(
        "hover:bg-blue-600 font-medium px-3 py-1 rounded transition",
        active && "bg-blue-700/50"
      )
      .children(tag)
  )
}

// The signed-in nav bar. The caller's children land in `<main>`.
export const LoggedInLayout = <M>(h: Html.H<M>, options: {
  readonly route: LoggedInRoute
  readonly session: Session
}) =>
  h.main
    .class("py-8")
    .forward((main) =>
      h.div
        .class("min-h-screen")
        .children(
          h.nav
            .class("bg-blue-500 text-white p-4")
            .children(
              h.div
                .class("max-w-4xl mx-auto flex justify-between items-center")
                .children(
                  h.ul
                    .class("flex gap-6 list-none")
                    .children(
                      NavLink(h, options.route, "Dashboard"),
                      NavLink(h, options.route, "Settings")
                    ),
                  h.div
                    .class("text-sm")
                    .children(`Signed in as ${options.session.email}`)
                )
            ),
          main
        )
    )
