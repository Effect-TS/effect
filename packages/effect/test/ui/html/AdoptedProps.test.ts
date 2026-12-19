// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Logger, Redacted, Schema, SchemaGetter } from "effect"
import { Command, Component, MessageLog, Route, Router, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"

const warnings = () => {
  const messages: Array<string> = []
  const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
    if (logLevel === "Warn") messages.push(String(message))
  })
  return { messages, layer: Logger.layer([logger]) }
}

const Switched = UiSchema.TaggedEnum({ Switched: { order: Schema.String } })
const OrderProps = Schema.Struct({ order: Schema.String })

// A Model derived from props, as a provider's snapshot is from its input.
const makeReader = () => {
  const calls: Array<string> = []
  const Track = Command.make(
    "Track",
    { args: { order: Schema.String } },
    ({ order }) => Effect.andThen(Effect.sync(() => calls.push(order)), Effect.never)
  )
  const Reader = Html.component({
    name: "Reader",
    props: OrderProps,
    model: Schema.String,
    message: Switched,
    events: Schema.Literal("switched")
  }).make({
    init: ($) => $.set($.props.order).run(Track.make({ order: $.props.order })),
    onPropsChange: (props) => Switched.Switched({ order: props.order }),
    update: ($, { order }) => $.set(order).run(Command.interrupt(Track)).run(Track.make({ order })).emit("switched"),
    view: (h, order) => h.p(`reader ${h.props.order}/${order}`)
  })
  return { Reader, calls }
}

const container = (html: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const element = document.body.appendChild(document.createElement("div"))
      element.innerHTML = html
      return element
    }),
    (element) => Effect.sync(() => element.remove())
  )
const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 30)))

const propsUpdates = (entries: ReadonlyArray<MessageLog.Entry>) =>
  entries.flatMap((entry) => entry._tag === "Update" && entry.source._tag === "Props" ? [entry.path] : [])

describe("hydrating under other props", () => {
  it.effect("delivers onPropsChange's message before the first render", () =>
    Effect.gen(function*() {
      const { Reader, calls } = makeReader()
      const emitted: Array<string> = []
      const Parent = Html.component({ name: "Parent", props: OrderProps, model: Schema.Null, message: Schema.Never })
        .make({
          init: () => null,
          update: ($) => $.model,
          view: (h) =>
            h.div(
              Reader(h, {
                key: "r",
                props: { order: h.props.order },
                onEmit: (event) => {
                  emitted.push(event)
                  return undefined
                }
              })
            )
        })
      const rendered = yield* HtmlServer.renderToHtml(Parent, { order: "order-1" })
      const app = yield* container(rendered.html)
      const log = MessageLog.makeMemory({ size: 100 })
      const root = yield* HtmlHydrate.hydrateEffect(Parent, { order: "order-2" }, app, rendered.state).pipe(
        Effect.provideService(MessageLog.MessageLog, log)
      )
      const first = app.textContent
      yield* root.adopted
      yield* tick
      assert.deepStrictEqual(rendered.state["/Parent/Reader[r]"], { model: "order-1", props: { order: "order-1" } })
      assert.isNull(rendered.state["/Parent"])
      assert.strictEqual(first, "reader order-2/order-2")
      assert.strictEqual(app.textContent, "reader order-2/order-2")
      // `init`'s Command is interrupted before it starts, and `onEmit` runs after the first paint.
      assert.deepStrictEqual(calls, ["order-2"])
      assert.deepStrictEqual(emitted, ["switched"])
      const entries = log.entries()
      assert.deepStrictEqual(propsUpdates(entries), ["/Parent/Reader[r]"])
      const replay = Story.fromLog(Reader, entries)
      assert.isUndefined(replay.divergence)
      assert.strictEqual(replay.model, "order-2")
      assert.strictEqual(replay.replayed, 1)
    }).pipe(Effect.scoped))

  it.effect("compares props by value after the round trip", () =>
    Effect.gen(function*() {
      const Changed = UiSchema.TaggedEnum({ Changed: {} })
      const Stamp = Html.component({
        name: "Stamp",
        props: Schema.Struct({ at: Schema.Date, tags: Schema.ReadonlySet(Schema.String) }),
        model: Schema.Number,
        message: Changed
      }).make({
        init: () => 0,
        onPropsChange: () => Changed.Changed(),
        update: ($) => $.model + 1,
        view: (h, changes) => h.p(`changes ${changes}`)
      })
      const props = () => ({ at: new Date(1000), tags: new Set(["a"]) })
      const rendered = yield* HtmlServer.renderToHtml(Stamp, props())
      const app = yield* container(rendered.html)
      const root = yield* HtmlHydrate.hydrateEffect(Stamp, props(), app, rendered.state)
      yield* root.adopted
      assert.strictEqual(app.textContent, "changes 0")
    }).pipe(Effect.scoped))

  it.effect("adopts without comparing props that hold a secret", () => {
    const { messages, layer } = warnings()
    return Effect.gen(function*() {
      const Secret = Html.component({
        name: "Secret",
        props: Schema.Struct({ order: Schema.String, token: Schema.Redacted(Schema.String) }),
        model: Schema.String,
        message: Switched
      }).make({
        init: ($) => $.props.order,
        onPropsChange: (props) => Switched.Switched({ order: props.order }),
        update: (_, { order }) => order,
        view: (h, order) => h.p(`${h.props.order}/${order}`)
      })
      const token = Redacted.make("top-secret")
      const rendered = yield* HtmlServer.renderToHtml(Secret, { order: "order-1", token })
      assert.notInclude(HtmlServer.serializeState(rendered.state), "top-secret")
      assert.strictEqual(rendered.state["/Secret"], "order-1")
      const app = yield* container(rendered.html)
      const root = yield* HtmlHydrate.hydrateEffect(Secret, { order: "order-2", token }, app, rendered.state)
      yield* root.adopted
      assert.strictEqual(app.textContent, "order-2/order-1")
      assert.deepStrictEqual(messages, [])
    }).pipe(Effect.provide(layer), Effect.scoped)
  })

  it.effect("adopts without comparing props that aren't JSON", () => {
    const { messages, layer } = warnings()
    return Effect.gen(function*() {
      const Callback = Html.component({
        name: "Callback",
        props: Schema.Struct({ order: Schema.String, onPick: Schema.Any }),
        model: Schema.String,
        message: Switched
      }).make({
        init: ($) => $.props.order,
        onPropsChange: (props) => Switched.Switched({ order: props.order }),
        update: (_, { order }) => order,
        view: (h, order) => h.p(`${h.props.order}/${order}`)
      })
      const props = { order: "order-1", onPick: () => {} }
      const rendered = yield* HtmlServer.renderToHtml(Callback, props)
      yield* HtmlServer.renderToHtml(Callback, props)
      assert.deepStrictEqual(JSON.parse(HtmlServer.serializeState(rendered.state))["/Callback"], { model: "order-1" })
      const app = yield* container(rendered.html)
      const root = yield* HtmlHydrate.hydrateEffect(
        Callback,
        { order: "order-2", onPick: () => {} },
        app,
        rendered.state
      )
      yield* root.adopted
      assert.strictEqual(app.textContent, "order-2/order-1")
      assert.lengthOf(messages, 1)
      assert.include(messages[0], "Callback: its props")
      assert.include(messages[0], "gets no onPropsChange message")
    }).pipe(Effect.provide(layer), Effect.scoped)
  })

  for (const placed of [true, false]) {
    it.effect(`gives a reader of a ${placed ? "placed" : "hosted"} provider its adopted value on the first render`, () =>
      Effect.gen(function*() {
        const drawn: Array<string> = []
        const Order = Component.define({
          name: "Order",
          props: OrderProps,
          model: Schema.String,
          message: Switched,
          shares: ({ model }) => model
        }).make({
          init: ($) => $.props.order,
          onPropsChange: (props) => Switched.Switched({ order: props.order }),
          update: (_, { order }) => order
        })
        const Reader = Html.component({
          name: "Reader",
          props: OrderProps,
          model: Schema.Null,
          message: Schema.Never,
          reads: { order: Order }
        }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => {
            drawn.push(`${h.props.order}/${h.reads.order}`)
            return h.p(`reader ${h.props.order}/${h.reads.order}`)
          }
        })
        const host = Html.component({
          name: placed ? "PlacedHost" : "HostedHost",
          props: OrderProps,
          model: Schema.Null,
          message: Schema.Never
        })
        const base = { init: () => null, update: () => null }
        const Host = placed
          ? host.make({
            ...base,
            view: (h) =>
              h.div(Order(h, { key: "o", props: h.props, view: () => Reader(h, { key: "r", props: h.props }) }))
          })
          : Component.provide(host.make({ ...base, view: (h) => h.div(Reader(h, { key: "r", props: h.props })) }), [{
            provider: Order,
            props: (props) => props
          }])
        const rendered = yield* HtmlServer.renderToHtml(Host, { order: "order-1" })
        const app = yield* container(rendered.html)
        drawn.length = 0
        const root = yield* HtmlHydrate.hydrateEffect(Host, { order: "order-2" }, app, rendered.state)
        yield* root.adopted
        yield* tick
        assert.strictEqual(app.textContent, "reader order-2/order-2")
        assert.deepStrictEqual(drawn, ["order-2/order-2"])
      }).pipe(Effect.scoped))
  }

  it.effect("passes Ssr.ssr", () =>
    Effect.gen(function*() {
      const { Reader } = makeReader()
      yield* ssr(Reader, { order: "order-1" })
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})

describe("restoring under other props", () => {
  it.effect("delivers onPropsChange's message to a child placed under a fresh parent", () => {
    const AppRoute = Route.union({ Home: Route.make("/"), Page: Route.make("/page") })
    const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute }, Go: { route: AppRoute } })
    const Next = UiSchema.TaggedEnum({ Next: {} })
    const { Reader, calls } = makeReader()
    // A page whose child's props come from its Model, which Back doesn't bring back.
    const Page = Component.define({ name: "Page", model: Schema.String, message: Next, restore: false }).make({
      init: () => "order-1",
      update: () => "order-2",
      view: (h, order) =>
        h.el(
          "main",
          h.el("button").on("click", Next.Next()).children("next"),
          Reader(h, { key: "r", props: { order } })
        )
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
          ChangedRoute: ({ route }) => route,
          Go: ({ route }) =>
            $.run(Router.push(AppRoute, route).pipe(Command.map(() => AppMessage.ChangedRoute({ route }))))
        }),
      subscriptions: (
        { model }
      ) => [Router.subscription(AppRoute, model, (route) => AppMessage.ChangedRoute({ route }))],
      view: (h, route) =>
        h.el(
          "div",
          h.el("button").on("click", AppMessage.Go({ route: AppRoute.Home() })).children("Home"),
          route._tag === "Page" ? Page(h, { key: "page" }) : h.el("h1", "Home")
        )
    })
    const history = Router.memoryHistory("/page")
    return Effect.gen(function*() {
      const root = yield* TestHost.mount(App, Router.props(AppRoute))
      yield* TestHost.settle
      Locator.fire(root.get(Locator.text("next", { exact: true })), "click")
      yield* TestHost.settle
      Locator.fire(root.get(Locator.text("Home", { exact: true })), "click")
      yield* TestHost.settle
      const from = root.log().length
      history.go(-1)
      yield* TestHost.settle
      assert.strictEqual(root.text(), "Homenextreader order-1/order-1")
      assert.deepStrictEqual(propsUpdates(root.log().slice(from)), ["/App/Page[page]/Reader[r]"])
      assert.deepStrictEqual(calls.slice(-1), ["order-1"])
    }).pipe(Effect.scoped, Effect.provide(Router.make({ routes: AppRoute, history })), Effect.provide(TestHost.layer()))
  })
})

describe("hot reload under other props", { concurrent: false }, () => {
  it.live("delivers onPropsChange's message", () =>
    Effect.gen(function*() {
      sessionStorage.clear()
      const { Reader } = makeReader()
      // Mounts the reader as the page's app, and saves it for a hot reload as the module is replaced.
      const mount = Effect.fnUntraced(function*(order: string) {
        const element = yield* container("")
        element.id = "app"
        yield* BrowserHost.mountEffect(Reader, { order }, element)
        yield* tick
        ;(window as any)[Symbol.for("effect/ui/hot")]()
        return element.textContent
      }, Effect.scoped)
      assert.strictEqual(yield* mount("order-1"), "reader order-1/order-1")
      assert.strictEqual(yield* mount("order-2"), "reader order-2/order-2")
    }).pipe(Effect.ensuring(Effect.sync(() => sessionStorage.clear()))))

  it.live("keeps the Model when its props only encode asynchronously", () => {
    const { messages, layer } = warnings()
    return Effect.gen(function*() {
      sessionStorage.clear()
      const Counter = Html.component({
        name: "Counter",
        props: Schema.Struct({
          label: Schema.String.pipe(Schema.encode({
            decode: SchemaGetter.passthrough(),
            encode: SchemaGetter.transformEffect((label: string) => Effect.as(Effect.sleep(1), label))
          }))
        }),
        model: Schema.Number,
        message: Schema.Literals(["Bump", "Relabel"])
      }).make({
        init: () => 0,
        onPropsChange: () => "Relabel" as const,
        update: ($, message) => message === "Bump" ? $.model + 1 : $.model,
        view: (h, count) => h.button.on("click", "Bump").children(`${h.props.label} ${count}`)
      })
      const mount = Effect.fnUntraced(function*(label: string, clicks: number) {
        const element = yield* container("")
        element.id = "app"
        yield* BrowserHost.mountEffect(Counter, { label }, element)
        yield* tick
        for (let index = 0; index < clicks; index++) element.querySelector("button")!.click()
        yield* tick
        ;(window as any)[Symbol.for("effect/ui/hot")]()
        return element.textContent
      }, Effect.scoped)
      assert.strictEqual(yield* mount("a", 2), "a 2")
      assert.strictEqual(yield* mount("b", 0), "b 2")
      assert.lengthOf(messages, 1)
      assert.include(messages[0], "Counter: its props")
    }).pipe(Effect.provide(layer), Effect.ensuring(Effect.sync(() => sessionStorage.clear())))
  })
})
