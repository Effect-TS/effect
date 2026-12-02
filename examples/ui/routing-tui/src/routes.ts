import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Issues: Route.make("/"),
  Issue: Route.make("/issues/:id", { params: { id: Schema.Int } })
})
