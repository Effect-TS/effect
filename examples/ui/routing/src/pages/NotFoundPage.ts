import type { Html } from "effect/ui/html"
import { AppRoute } from "../routes.ts"

export const NotFoundPage = <M>(h: Html.H<M>, path: string) =>
  h.div.children(
    h.h1
      .class("text-4xl font-bold text-red-600 mb-6")
      .children("404 - Page Not Found"),
    h.p
      .class("text-lg text-gray-600 mb-4")
      .children(`The path "${path}" was not found.`),
    h.a
      .attr("href", AppRoute.Home.href())
      .class("text-blue-500 hover:underline")
      .children("← Go Home")
  )
