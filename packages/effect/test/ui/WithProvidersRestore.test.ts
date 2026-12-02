// SPIKE for EFF-5162: what `restore` does for a hosted provider.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Command, Component, Route, Router, UiSchema } from "effect/ui"
import { Locator, Scene, TestHost } from "effect/ui/testing"

const AppRoute = Route.union({ Home: Route.make("/"), Page: Route.make("/page") })
const Bump = UiSchema.TaggedEnum({ Bumped: {} })

const counter = (name: string, restore: false | undefined) =>
  Component.define({
    name,
    model: Schema.Number,
    message: Bump,
    restore,
    shares: { value: ({ model }) => model, receives: ["Bumped"] }
  }).make({ init: () => 0, update: ($) => $.model + 1 })

const Kept = counter("Kept", undefined)
const Fresh = counter("Fresh", false)

const Reader = Component.define({
  name: "Reader",
  model: Schema.Null,
  message: Bump,
  reads: { kept: Kept, fresh: Fresh }
}).make({
  init: () => null,
  update: ($, message) => $.send(Kept, message).send(Fresh, message),
  view: (h) => h.el("button").on("click", Bump.Bumped()).children(`kept ${h.reads.kept} fresh ${h.reads.fresh}`)
})

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  Go: { route: AppRoute },
  Navigated: {}
})

const App = Component.define({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: AppRoute,
  message: AppMessage
}).make({
  init: ($) => $.props.route,
  update: ($, message) =>
    AppMessage.match(message, {
      ChangedRoute: (changed) => changed.route,
      Go: ({ route }) => $.run(Router.push(AppRoute, route).pipe(Command.map(() => AppMessage.Navigated()))),
      Navigated: () => $.model
    }),
  subscriptions: ({ model: route }) => [
    Router.subscription(AppRoute, route, (next) => AppMessage.ChangedRoute({ route: next }))
  ],
  view: (h) =>
    h.el(
      "div",
      h.el("button").on("click", AppMessage.Go({ route: AppRoute.Home() })).children("Home"),
      Reader(h, {})
    )
}).pipe(Component.withProviders([Kept, Fresh]))

const click = (root: TestHost.TestRoot<unknown, never, unknown>, text: string) =>
  Locator.fire(root.get(Locator.text(text, { exact: true })), "click")

describe("restore of a hosted provider (spike)", () => {
  it.effect("Back and Forward leave a mounted host's providers alone, and a reload restores them unless restore is false", () =>
    Effect.gen(function*() {
      const history = Router.memoryHistory("/page")
      const router = Router.make({ routes: AppRoute, history })
      yield* Effect.gen(function*() {
        const app = yield* TestHost.mount(App, Router.props(AppRoute))
        yield* TestHost.settle
        click(app, "kept 0 fresh 0")
        yield* TestHost.settle
        click(app, "Home")
        yield* TestHost.settle
        click(app, "kept 1 fresh 1")
        yield* TestHost.settle
        history.go(-1)
        yield* TestHost.settle
        // The host stayed mounted: Back doesn't take its providers back to what the entry saved.
        assert.include(app.text(), "kept 2 fresh 2")
      }).pipe(Effect.scoped, Effect.provide(router))
      const reloaded = yield* Effect.gen(function*() {
        const app = yield* TestHost.mount(App, Router.props(AppRoute))
        yield* TestHost.settle
        return app.text()
      }).pipe(Effect.scoped, Effect.provide(router))
      // What the entry saved when the app left it, as for the host's own Model.
      assert.strictEqual(reloaded, "Homekept 1 fresh 0")
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("a Scene of a reader takes the providers' values, and a Scene of the host is shallow", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(App, { route: AppRoute.Page() }).pipe(
        Effect.map((scene) => Locator.textOf(scene.root)),
        Effect.catchCause((cause) => Effect.succeed("SCENE FAILED " + String(cause).slice(0, 300)))
      )
      assert.strictEqual(scene, "Home")
      const given = yield* Scene.make(App, { route: AppRoute.Page() }).pipe(
        Effect.map((scene) => Locator.textOf(scene.shared(Kept, 5).shared(Fresh, 6).root)),
        Effect.catchCause((cause) => Effect.succeed("SCENE2 FAILED " + String(cause).slice(0, 300)))
      )
      assert.strictEqual(given, "Home")
      const reader = yield* Scene.make(Reader, {}).pipe(
        Effect.map((scene) => Locator.textOf(scene.shared(Kept, 5).shared(Fresh, 6).root)),
        Effect.catchCause((cause) => Effect.succeed("SCENE3 FAILED " + String(cause).slice(0, 1200)))
      )
      assert.strictEqual(reader, "kept 5 fresh 6")
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})
