import { Context, Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Query, Route, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

export const AppRoute = Route.union({
  Mode: Route.make("/:mode", { params: { mode: Schema.String } })
})

/** Fetches by id: the server's takes its time, and the browser's says it ran. */
export class Api extends Context.Service<Api, {
  readonly get: (id: string) => Effect.Effect<string>
}>()("check/Api") {}

export class GetItem extends Query.Service<GetItem>()("GetItem", {
  args: { id: Schema.String },
  success: Schema.String,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api) => ({ id }) => api.get(id)))
}

const Message = UiSchema.TaggedEnum({ Clicked: {} })
const rows = Array.from({ length: 200 }, (_, i) => i)

const text = AsyncResult.match({
  onInitial: () => "Loading…",
  onFailure: () => "Failed",
  onSuccess: ({ value }: AsyncResult.Success<string, never>) => value
})

export const App = Html.component({
  name: "App",
  model: Schema.Struct({ clicks: Schema.Number }),
  message: Message,
  queries: {
    fast: { query: GetItem, args: () => ({ id: "fast" }) },
    slow: { query: GetItem, args: () => ({ id: "slow" }) }
  }
}).make({
  init: () => ({ clicks: 0 }),
  update: ($) => ({ clicks: $.model.clicks + 1 }),
  view: (h, { clicks }) =>
    h.main(
      h.h1("Dashboard"),
      h.section(h.h2("Visitors"), h.p.attr("id", "fast").children(text(h.queries.fast))),
      h.section(h.h2("Revenue by region"), h.p.attr("id", "slow").children(text(h.queries.slow))),
      h.button.on("click", Message.Clicked()).children(`Clicked ${clicks}`),
      AsyncResult.isSuccess(h.queries.slow)
        ? h.div(rows.map((i) => h.p.key(String(i)).children(`Row ${i}`)))
        : null
    )
}).pipe(Component.provide(GetItem.layer))

export const layerApi = (get: (id: string) => Effect.Effect<string>) => Layer.succeed(Api, { get })
