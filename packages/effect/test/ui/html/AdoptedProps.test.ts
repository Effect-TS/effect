// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Redacted, Schema, SchemaGetter } from "effect"
import { Command, Component, Feature, MessageLog, Route, Router, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"

const Switched = UiSchema.TaggedEnum({ Switched: { order: Schema.String } })
const OrderProps = Schema.Struct({ order: Schema.String })

// A Model derived from props, as a provider's snapshot is from its input. Its Model decodes once `gate` completes.
const makeReader = (options?: { readonly restore?: (model: string) => string }) => {
  const calls: Array<string> = []
  const state = { gate: Effect.void as Effect.Effect<void> }
  const Track = Command.make(
    "Track",
    { args: { order: Schema.String } },
    ({ order }) => Effect.andThen(Effect.sync(() => calls.push(order)), Effect.never)
  )
  const Reader = Html.component({
    name: "Reader",
    props: OrderProps,
    model: Schema.String.pipe(Schema.decode({
      decode: SchemaGetter.transformEffect((order: string) => Effect.as(Effect.suspend(() => state.gate), order)),
      encode: SchemaGetter.passthrough()
    })),
    message: Switched,
    restore: options?.restore
  }).make({
    init: ($) => $.set($.props.order).run(Track.make({ order: $.props.order })),
    onPropsChange: (props) => Switched.Switched({ order: props.order }),
    update: ($, { order }) => $.set(order).run(Command.interrupt(Track)).run(Track.make({ order })),
    view: (h, order) => h.p(`reader ${h.props.order}/${order}`)
  })
  return { Reader, calls, state }
}

const parentOf = (place: (h: any, order: string) => unknown) =>
  Html.component({ name: "Parent", props: OrderProps, model: Schema.Null, message: Schema.Never }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => h.div(place(h, h.props.order) as never)
  })

// A root this file renders, hydrates or mounts.
type Root<Msg, R = never> = Component.Members<string, any, any, Msg, any, R, any, any>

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

// Renders `component` with order-1 and hydrates `client` with `order`. `hold` gets a gate that opens after the first
// render.
const hydrate = Effect.fnUntraced(function*<Msg>(
  component: Root<Msg>,
  order: string,
  options?: {
    readonly client?: Root<Msg> | undefined
    readonly hold?: ((gate: Effect.Effect<void>) => void) | undefined
  }
) {
  const rendered = yield* HtmlServer.renderToHtml(component, { order: "order-1" } as never)
  const app = yield* container(rendered.html)
  const log = MessageLog.makeMemory({ size: 100 })
  const latch = yield* Deferred.make<void>()
  options?.hold?.(Deferred.await(latch))
  const root = yield* HtmlHydrate.hydrateEffect(options?.client ?? component, { order } as never, app, rendered.state)
    .pipe(
      Effect.provideService(MessageLog.MessageLog, log)
    )
  const first = app.textContent
  yield* Deferred.succeed(latch, undefined)
  yield* root.adopted
  yield* tick
  return { state: rendered.state, first, text: app.textContent, log: log.entries() }
})

describe("hydrating under other props", () => {
  it.effect("delivers onPropsChange's message before the first render", () =>
    Effect.gen(function*() {
      const { Reader, calls } = makeReader()
      const Parent = parentOf((h, order) => Reader(h, { key: "r", props: { order } }))
      const result = yield* hydrate(Parent, "order-2")
      assert.deepStrictEqual(result.state["/Parent/Reader[r]"], { model: "order-1", props: { order: "order-1" } })
      assert.isNull(result.state["/Parent"])
      assert.strictEqual(result.first, "reader order-2/order-2")
      assert.strictEqual(result.text, "reader order-2/order-2")
      // `init`'s Command is interrupted before it starts.
      assert.deepStrictEqual(calls, ["order-2"])
      assert.deepStrictEqual(propsUpdates(result.log), ["/Parent/Reader[r]"])
      const replay = Story.fromLog(Reader, result.log)
      assert.isUndefined(replay.divergence)
      assert.strictEqual(replay.model, "order-2")
      assert.strictEqual(replay.replayed, 1)
    }).pipe(Effect.scoped))

  it.effect("sends nothing under the server's props", () =>
    Effect.gen(function*() {
      const { Reader, calls } = makeReader()
      const Parent = parentOf((h, order) => Reader(h, { key: "r", props: { order } }))
      const result = yield* hydrate(Parent, "order-1")
      assert.strictEqual(result.text, "reader order-1/order-1")
      assert.deepStrictEqual(calls, ["order-1"])
      assert.deepStrictEqual(propsUpdates(result.log), [])
    }).pipe(Effect.scoped))

  it.effect("delivers it to a root", () =>
    Effect.gen(function*() {
      const { Reader } = makeReader()
      const result = yield* hydrate(Reader, "order-2")
      assert.strictEqual(result.first, "reader order-2/order-2")
      assert.deepStrictEqual(propsUpdates(result.log), ["/Reader"])
    }).pipe(Effect.scoped))

  it.effect("delivers it to a child whose Layer is still building", () =>
    Effect.gen(function*() {
      const { Reader, calls } = makeReader()
      let gate: Effect.Effect<void> = Effect.void
      const Gated = Component.provide(Reader, Layer.effectDiscard(Effect.suspend(() => gate)))
      const Parent = parentOf((h, order) => Gated(h, { key: "r", props: { order } }))
      const result = yield* hydrate(Parent, "order-2", { hold: (open) => gate = open })
      assert.strictEqual(result.first, "reader order-2/order-2")
      assert.strictEqual(result.text, "reader order-2/order-2")
      assert.deepStrictEqual(calls, ["order-2"])
      assert.deepStrictEqual(
        result.log.flatMap((entry) =>
          entry._tag === "Waiting" || (entry._tag === "Update" && entry.source._tag === "Props") ? [entry._tag] : []
        ),
        ["Waiting", "Update"]
      )
    }).pipe(Effect.scoped))

  it.effect("delivers it to a lazy child once its module loads", () =>
    Effect.gen(function*() {
      const { Reader } = makeReader()
      const parent = (load: () => Promise<typeof Reader>) => {
        const Lazy = Component.lazy("Reader", load)
        return parentOf((h, order) => Lazy(h, { key: "r", props: { order }, fallback: () => h.p("loading") }))
      }
      let gate: Effect.Effect<void> = Effect.void
      const result = yield* hydrate(parent(() => Promise.resolve(Reader)), "order-2", {
        client: parent(() => Effect.runPromise(Effect.as(gate, Reader))),
        hold: (open) => gate = open
      })
      assert.strictEqual(result.first, "reader order-1/order-1")
      assert.strictEqual(result.text, "reader order-2/order-2")
      assert.lengthOf(propsUpdates(result.log), 1)
    }).pipe(Effect.scoped))

  it.effect("delivers it to a Feature child once its Layer is ready", () =>
    Effect.gen(function*() {
      class Panel extends Feature.Service<Panel>()("Panel", { props: OrderProps }) {}
      const { Reader } = makeReader()
      let gate: Effect.Effect<void> = Effect.void
      const Parent = parentOf((h, order) =>
        Panel.render(h, { key: "p", props: { order }, fallback: () => h.p("loading") })
      ).pipe(Component.provide(Layer.merge(Panel.toLayer(Reader), Layer.effectDiscard(Effect.suspend(() => gate)))))
      const result = yield* hydrate(Parent, "order-2", { hold: (open) => gate = open })
      assert.strictEqual(result.first, "reader order-1/order-1")
      assert.strictEqual(result.text, "reader order-2/order-2")
      assert.lengthOf(propsUpdates(result.log), 1)
    }).pipe(Effect.scoped))

  it.effect("delivers it to a bound child whose state decodes asynchronously", () =>
    Effect.gen(function*() {
      const { Reader, state } = makeReader()
      const Parent = Html.component({
        name: "Parent",
        props: OrderProps,
        model: Schema.Null,
        message: Schema.Never,
        children: ($) => ({ reader: Component.child(Reader, { key: "r", props: { order: $.props.order } }) })
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.div(h.children.reader())
      })
      const result = yield* hydrate(Parent, "order-2", { hold: (open) => state.gate = open })
      assert.strictEqual(result.first, "reader order-1/order-1")
      assert.strictEqual(result.text, "reader order-2/order-2")
      assert.deepStrictEqual(propsUpdates(result.log), ["/Parent/Reader[r]"])
    }).pipe(Effect.scoped))

  it.effect("passes an event its update emits to the parent's onEmit", () =>
    Effect.gen(function*() {
      const Child = Html.component({
        name: "Child",
        props: OrderProps,
        model: Schema.String,
        message: Switched,
        events: Schema.Literal("switched")
      }).make({
        init: ($) => $.props.order,
        onPropsChange: (props) => Switched.Switched({ order: props.order }),
        update: ($, { order }) => $.set(order).emit("switched"),
        view: (h, order) => h.p(`${h.props.order}/${order}`)
      })
      const Seen = UiSchema.TaggedEnum({ Seen: {} })
      const Top = Html.component({ name: "Top", props: OrderProps, model: Schema.Number, message: Seen }).make({
        init: () => 0,
        update: ($) => $.model + 1,
        view: (h, seen) =>
          h.div(`seen ${seen} `, Child(h, { key: "c", props: { order: h.props.order }, onEmit: () => Seen.Seen() }))
      })
      const result = yield* hydrate(Top, "order-2")
      assert.strictEqual(result.text, "seen 1 order-2/order-2")
    }).pipe(Effect.scoped))

  it.effect("delivers it to a root rendered with undefined props", () =>
    Effect.gen(function*() {
      const seen: Array<unknown> = []
      const Label = Html.component({
        name: "Label",
        props: Schema.UndefinedOr(Schema.String),
        model: Schema.String,
        message: Schema.String
      }).make({
        init: ($) => $.props ?? "none",
        onPropsChange: (props, previous) => {
          seen.push(previous)
          return props ?? "none"
        },
        update: (_, label) => label,
        view: (h, label) => h.p(label)
      })
      const rendered = yield* HtmlServer.renderToHtml(Label, undefined)
      const app = yield* container(rendered.html)
      yield* HtmlHydrate.hydrateEffect(Label, "new", app, rendered.state)
      assert.strictEqual(app.textContent, "new")
      assert.deepStrictEqual(seen, [undefined])
    }).pipe(Effect.scoped))

  it.live("waits for props that convert asynchronously while rendering and hydrating", () =>
    Effect.gen(function*() {
      const slow = SchemaGetter.transformEffect((label: string) => Effect.as(Effect.sleep(1), label))
      const Labelled = Html.component({
        name: "Labelled",
        props: Schema.Struct({ label: Schema.String.pipe(Schema.decode({ decode: slow, encode: slow })) }),
        model: Schema.String,
        message: Schema.String
      }).make({
        init: ($) => $.props.label,
        onPropsChange: (props) => props.label,
        update: (_, label) => label,
        view: (h, label) => h.p(`${h.props.label}/${label}`)
      })
      const rendered = yield* HtmlServer.renderToHtml(Labelled, { label: "a" })
      assert.deepStrictEqual(rendered.state["/Labelled"], { model: "a", props: { label: "a" } })
      const app = yield* container(rendered.html)
      const root = yield* HtmlHydrate.hydrateEffect(Labelled, { label: "b" }, app, rendered.state)
      yield* root.adopted
      assert.strictEqual(app.textContent, "b/b")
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

  it.effect("adopts without comparing props that hold a secret", () =>
    Effect.gen(function*() {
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
    }).pipe(Effect.scoped))

  it.effect("fails the instance when onPropsChange throws", () =>
    Effect.gen(function*() {
      const Thrower = Html.component({ name: "Thrower", props: OrderProps, model: Schema.String, message: Switched })
        .make({
          init: ($) => $.props.order,
          onPropsChange: () => {
            throw new Error("boom")
          },
          update: (_, { order }) => order,
          view: (h, order) => h.p(order)
        })
      const Parent = parentOf((h, order) => Thrower(h, { key: "t", props: { order }, fallback: () => h.p("failed") }))
      const result = yield* hydrate(Parent, "order-2")
      assert.strictEqual(result.text, "failed")
      assert.deepStrictEqual(
        result.log.flatMap((entry) => entry._tag === "Failed" ? [[entry.path, entry.in]] : []),
        [["/Parent/Thrower[t]", "props"]]
      )
    }).pipe(Effect.scoped))

  it.effect("adopts without comparing props that aren't JSON", () =>
    Effect.gen(function*() {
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
      const rendered = yield* HtmlServer.renderToHtml(Callback, { order: "order-1", onPick: () => {} })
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
    }).pipe(Effect.scoped))

  it.effect("passes Ssr.ssr", () =>
    Effect.gen(function*() {
      const { Reader } = makeReader()
      yield* ssr(parentOf((h, order) => Reader(h, { key: "r", props: { order } })), { order: "order-1" })
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})

const AppRoute = Route.union({ Home: Route.make("/"), Page: Route.make("/page") })
const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute }, Go: { route: AppRoute } })
const Next = UiSchema.TaggedEnum({ Next: {} })

// A page whose child's props come from its Model, which Back brings back only when `restore` isn't `false`.
const app = (restore: false | undefined, child: (h: any, order: string) => unknown, provide = (page: any) => page) => {
  const Page = provide(
    Component.define({ name: "Page", model: Schema.String, message: Next, restore }).make({
      init: () => "order-1",
      update: () => "order-2",
      view: (h, order) =>
        h.el("main", h.el("button").on("click", Next.Next()).children("next"), child(h, order) as never)
    })
  )
  return Component.define({
    name: "App",
    props: Schema.Struct({ route: AppRoute }),
    model: AppRoute,
    message: AppMessage
  })
    .make({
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
}

// Moves the page to order-2, leaves it and comes Back.
const back = Effect.fnUntraced(function*<Msg, R>(App: Root<Msg, R>) {
  const history = Router.memoryHistory("/page")
  return yield* Effect.gen(function*() {
    const root = yield* TestHost.mount(App, Router.props(AppRoute) as never)
    yield* TestHost.settle
    Locator.fire(root.get(Locator.text("next", { exact: true })), "click")
    yield* TestHost.settle
    Locator.fire(root.get(Locator.text("Home", { exact: true })), "click")
    yield* TestHost.settle
    const from = root.log().length
    history.go(-1)
    yield* TestHost.settle
    return { text: root.text(), log: root.log().slice(from) }
  }).pipe(Effect.scoped, Effect.provide(Router.make({ routes: AppRoute, history })))
}, Effect.provide(TestHost.layer()))

describe("restoring under other props", () => {
  const placed = (Reader: ReturnType<typeof makeReader>["Reader"]) => (h: any, order: string) =>
    Reader(h, { key: "r", props: { order } })

  it.effect("delivers onPropsChange's message to a child placed under a fresh parent", () =>
    Effect.gen(function*() {
      const { Reader, calls } = makeReader()
      const result = yield* back(app(false, placed(Reader)))
      assert.strictEqual(result.text, "Homenextreader order-1/order-1")
      assert.deepStrictEqual(propsUpdates(result.log), ["/App/Page[page]/Reader[r]"])
      assert.deepStrictEqual(calls.slice(-1), ["order-1"])
    }))

  it.effect("sends nothing under a restored parent", () =>
    Effect.gen(function*() {
      const { Reader } = makeReader()
      const result = yield* back(app(undefined, placed(Reader)))
      assert.strictEqual(result.text, "Homenextreader order-2/order-2")
      assert.deepStrictEqual(propsUpdates(result.log), [])
    }))

  it.effect("delivers it to a child with a restore function", () =>
    Effect.gen(function*() {
      const { Reader } = makeReader({ restore: (order) => order })
      const result = yield* back(app(false, placed(Reader)))
      assert.strictEqual(result.text, "Homenextreader order-1/order-1")
      assert.lengthOf(propsUpdates(result.log), 1)
    }))

  it.effect("delivers it to a hosted provider whose props derive from the host's Model", () =>
    Effect.gen(function*() {
      const Provider = Component.define({
        name: "Provider",
        props: OrderProps,
        model: Schema.String,
        message: Switched,
        shares: { value: ({ model, props }) => `reader ${props.order}/${model}` }
      }).make({
        init: ($) => $.props.order,
        onPropsChange: (props) => Switched.Switched({ order: props.order }),
        update: (_, { order }) => order
      })
      const Consumer = Component.define({
        name: "Consumer",
        model: Schema.Null,
        message: Schema.Never,
        reads: { provider: Provider }
      })
        .make({ init: () => null, update: ($) => $.model, view: (h) => h.el("p", h.reads.provider) })
      const result = yield* back(app(
        false,
        (h) => Consumer(h, {}),
        (page) => Component.provide(page, [{ provider: Provider, props: (_: unknown, order: string) => ({ order }) }])
      ))
      assert.strictEqual(result.text, "Homenextreader order-1/order-1")
      assert.deepStrictEqual(propsUpdates(result.log), ["/App/Page[page]/Provider[%provider]"])
    }))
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

  it.live("keeps the Model when its props only encode asynchronously", () =>
    Effect.gen(function*() {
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
    }).pipe(Effect.ensuring(Effect.sync(() => sessionStorage.clear()))))
})
