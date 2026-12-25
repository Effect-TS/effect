import { Schema } from "effect"
import { Route } from "effect/ui"
import { labelOf } from "./domain/domains/Domain.ts"

export const AppRoute = Route.union({
  Search: Route.make("/", { search: { q: Schema.optional(Schema.String) } }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type

export const queryOf = (route: AppRoute): string =>
  route._tag === "Search" ? route.search.q ?? "" : ""

export const labelOfRoute = (route: AppRoute): string | undefined =>
  labelOf(queryOf(route))
