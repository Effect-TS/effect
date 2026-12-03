import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Schema, SchemaGetter } from "effect"
import { Command, Component, Feature, type MessageLog, Route, Router, UiSchema, type View } from "effect/ui"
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

// The host, around the reader `child` renders.
const Shell = (child: (h: any) => any) =>
  Component.define({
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
        child(h)
      )
  })

const App = Shell((h) => Reader(h, {})).pipe(Component.withProviders([Kept, Fresh]))

// Takes the route the host is at as props.
const Place = Component.define({
  name: "Place",
  props: Schema.Struct({ at: Schema.String }),
  model: Schema.Number,
  message: Bump,
  shares: { value: ({ model, props }) => `${props.at} ${model}`, receives: ["Bumped"] }
}).make({ init: () => 0, update: ($) => $.model + 1 })

const PlaceReader = Component.define({
  name: "PlaceReader",
  model: Schema.Null,
  message: Bump,
  reads: { place: Place }
}).make({
  init: () => null,
  update: ($, message) => $.send(Place, message),
  view: (h) => h.el("button").on("click", Bump.Bumped()).children(`place ${h.reads.place}`)
})

const Placed = Component.withProviders(Shell((h) => PlaceReader(h, {})), [[Place, (_, route) => ({ at: route._tag })]])

const click = (root: TestHost.TestRoot<unknown, never, unknown>, text: string) =>
  Locator.fire(root.get(Locator.text(text, { exact: true })), "click")

const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 30)))

// A Model that decodes once `state.gate` completes.
const gated = <S extends Schema.Codec<any, any>>(schema: S) => {
  const state = { gate: Effect.void as Effect.Effect<void> }
  return {
    state,
    schema: schema.pipe(Schema.decode({
      decode: SchemaGetter.transformEffect((value: S["Type"]) => Effect.as(Effect.suspend(() => state.gate), value)),
      encode: SchemaGetter.passthrough()
    }))
  }
}

// Mounts `root`, runs `f` with it and saves the entry, then mounts it again as after a reload, with saved state
// decoding a tick later.
const twice = Effect.fnUntraced(function*<Model, Msg, V extends View.Elements, E>(
  root: Component.Members<string, {}, Model, Msg, never, never, V, any>,
  state: { gate: Effect.Effect<void> },
  f: (app: TestHost.TestRoot<unknown, never, unknown>) => Effect.Effect<void, E, TestHost.TestHost>
) {
  const history = Router.memoryHistory("/")
  const router = () => Router.make({ routes: AppRoute, history })
  const mount = Effect.andThen(TestHost.mount(root, {}), (app) => Effect.as(TestHost.settle, app))
  yield* Effect.gen(function*() {
    yield* f(yield* mount)
    yield* (yield* Router.Router).push(AppRoute.Page())
    history.go(-1)
  }).pipe(Effect.scoped, Effect.provide(router()))
  const latch = yield* Deferred.make<void>()
  state.gate = Deferred.await(latch)
  return yield* Effect.gen(function*() {
    yield* Effect.forkScoped(Effect.andThen(tick, Deferred.succeed(latch, undefined)))
    const app = yield* mount
    yield* tick
    yield* TestHost.settle
    return app
  }).pipe(Effect.map((app) => [app.text(), app.log()] as const), Effect.scoped, Effect.provide(router()))
})

describe("restore of a hosted provider", () => {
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

  it.effect("a reload restores a provider's Model and gives it the props of the host it restores", () =>
    Effect.gen(function*() {
      const history = Router.memoryHistory("/page")
      const router = Router.make({ routes: AppRoute, history })
      yield* Effect.gen(function*() {
        const app = yield* TestHost.mount(Placed, Router.props(AppRoute))
        yield* TestHost.settle
        click(app, "place Page 0")
        yield* TestHost.settle
        click(app, "Home")
        yield* TestHost.settle
        click(app, "place Home 1")
        yield* TestHost.settle
        history.go(-1)
        yield* TestHost.settle
        // The host stayed mounted: the provider keeps its Model and takes the route's props.
        assert.include(app.text(), "place Page 2")
      }).pipe(Effect.scoped, Effect.provide(router))
      const reloaded = yield* Effect.gen(function*() {
        const app = yield* TestHost.mount(Placed, Router.props(AppRoute))
        yield* TestHost.settle
        return [app.text(), app.log().filter((entry) => entry._tag === "PropsChanged").length] as const
      }).pipe(Effect.scoped, Effect.provide(router))
      // What the entry saved when the app left it, with props from the restored route.
      assert.deepStrictEqual(reloaded, ["Homeplace Page 1", 0])
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect.each(
    [["root", undefined], ["child", undefined], ["root", false], ["child", false], ["feature", undefined]] as const
  )(
    "a reload restores the provider of a %s host with restore %s whose Model decodes later, before the host reads it",
    ([place, restore]) =>
      Effect.gen(function*() {
        const { schema, state } = gated(Schema.Number)
        const Count = Component.define({
          name: "Count",
          model: schema,
          message: Bump,
          shares: { value: ({ model }) => model, receives: ["Bumped"] }
        }).make({ init: () => 0, update: ($) => $.model + 1 })
        const Host = Component.define({
          name: "Host",
          model: Schema.Null,
          message: Bump,
          restore,
          reads: { count: Count }
        }).make({
          init: () => null,
          update: ($, message) => $.send(Count, message),
          view: (h) => h.el("button").on("click", Bump.Bumped()).children(`count ${h.reads.count}`)
        }).pipe(Component.withProviders([Count]))
        const Outer = Component.define({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.el("main", Host(h, {}))
        })
        class HostFeature extends Feature.Service<HostFeature>()("Host", { props: Schema.Struct({}) }) {}
        const Featured = Component.define({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.el("main", HostFeature.render(h, { props: {}, fallback: () => h.text("") }))
        }).pipe(Component.provide(HostFeature.toLayer(Host)))
        const bump = (app: TestHost.TestRoot<unknown, never, unknown>) => {
          click(app, "count 0")
          return TestHost.settle
        }
        const [text] = yield* (place === "root"
          ? twice(Host, state, bump)
          : place === "child"
          ? twice(Outer, state, bump)
          : twice(Featured, state, bump))
        assert.strictEqual(text, "count 1")
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("a reload keeps a provider's collected reports while a reader below its host decodes", () =>
    Effect.gen(function*() {
      const GroupMessage = UiSchema.TaggedEnum({ ChangedOn: { on: Schema.Boolean } })
      const Group = Component.define({
        name: "Group",
        model: Schema.Boolean,
        message: GroupMessage,
        shares: {
          value: ({ model }) => model,
          collects: {
            schema: Schema.Boolean,
            onChange: (reports) => GroupMessage.ChangedOn({ on: reports.includes(true) })
          }
        }
      }).make({ init: () => false, update: (_, { on }) => on })
      const { schema, state } = gated(Schema.Boolean)
      const Toggle = Component.define({
        name: "Toggle",
        model: schema,
        message: Bump,
        reads: { group: { owner: Group, report: (on: boolean) => on } }
      }).make({
        init: () => false,
        update: ($) => !$.model,
        view: (h) => h.el("button").on("click", Bump.Bumped()).children(`on ${h.reads.group}`)
      })
      const Host = Component.define({ name: "Host", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.el("main", Toggle(h, {}))
      }).pipe(Component.withProviders([Group]))
      const [text, log] = yield* twice(Host, state, (app) => {
        click(app, "on false")
        return TestHost.settle
      })
      assert.strictEqual(text, "on true")
      const collected = (entry: MessageLog.Entry) => entry._tag === "Update" && entry.source._tag === "Collected"
      assert.isFalse(log.some(collected))
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("a Scene of a reader takes the providers' values, and a Scene of the host is shallow", () =>
    Effect.gen(function*() {
      const host = yield* Scene.make(App, { route: AppRoute.Page() })
      assert.strictEqual(Locator.textOf(host.root), "Home")
      const reader = yield* Scene.make(Reader, {})
      assert.strictEqual(Locator.textOf(reader.shared(Kept, 5).shared(Fresh, 6).root), "kept 5 fresh 6")
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})
