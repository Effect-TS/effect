import { Schema } from "effect"
import { Route } from "effect/ui"

export const AppRoute = Route.union({
  Issues: Route.make("/"),
  Issue: Route.make("/issues/:id", { params: { id: Schema.Int } })
})
