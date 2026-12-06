import { Context, Effect, Layer, Schema, Stream } from "effect"
import { Component, Route, Router } from "effect/ui"
import { BrowserHost, BrowserRouter, Html } from "effect/ui/html"

const AppRoute = Route.union({
  Home: Route.make("/"),
  Person: Route.make("/people/:id", { params: { id: Schema.Number } })
})

class Bio extends Context.Service<Bio, string>()("Bio") {}

// The page gets its height once its Layer builds, as with data that loads, so it can only be
// scrolled once the navigation settles.
const Person = Html.component({
  name: "Person",
  props: Schema.Struct({ id: Schema.Number }),
  model: Schema.Struct({ id: Schema.Number }),
  message: Schema.Never
}).make({
  init: ($) => ({ id: $.props.id }),
  update: ($) => $.model,
  view: (h, { id }) => h.h1.attr("style", "height: 5000px").children(`Person ${id}`)
}).pipe(Component.provide(Layer.effect(Bio, Effect.as(Effect.sleep("300 millis"), "bio"))))

const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: AppRoute,
  message: AppRoute
}).make({
  init: ($) => $.props.route,
  update: (_, route) => route,
  subscriptions: ({ model }) => [Router.subscription(AppRoute, model, (next) => next)],
  view: (h, route) =>
    AppRoute.match(route, {
      Home: () =>
        h.h1.attr("style", "height: 5000px").children(
          h.a.attr("href", AppRoute.print(AppRoute.Person({ params: { id: 1 } }))).children("Home")
        ),
      Person: (route) => Person(h, { key: AppRoute.print(route), props: { id: route.params.id } })
    })
})

/** Marks the body with the URL of each settled navigation, the initial load's included. */
const Settled = Layer.effectDiscard(Effect.gen(function*() {
  const router = yield* Router.Router
  yield* Effect.forkScoped(Stream.runForEach(router.settled, (settled) =>
    Effect.sync(() => {
      document.body.dataset.settled = settled.location.url
    })))
}))

BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("root")!).pipe(
  Layer.provide(Settled.pipe(Layer.provideMerge(BrowserRouter.layer({ routes: AppRoute })))),
  Layer.launch,
  Effect.runFork
)
document.body.dataset.ready = ""
