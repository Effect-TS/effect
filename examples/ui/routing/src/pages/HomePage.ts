import type { Html } from "effect/ui/html"

export const HomePage = <M>(h: Html.H<M>) =>
  h.div.children(
    h.h1
      .class("text-4xl font-bold text-gray-800 mb-6")
      .children("Welcome Home"),
    h.p
      .class("text-lg text-gray-600 mb-4")
      .children(
        "This is a routing example built with Effect UI. Navigate using the links above to see different routes in action."
      )
  )
