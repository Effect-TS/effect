// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer, Schema, SchemaGetter } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import { Locator, Story, TestHost } from "effect/ui/testing"

const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 30)))
const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)
const provideHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()))
const click = (root: { readonly get: (locator: Locator.Locator) => unknown }, text: string) =>
  Locator.fire(root.get(Locator.text(text, { exact: true })) as never, "click")

const SidebarMessage = UiSchema.TaggedEnum({ Toggled: {}, Boom: {} })

/** A sidebar provider, a reader of it two levels below the host, and the host. */
const make = (model: Schema.Codec<boolean, any> = Schema.Boolean, restore?: false) => {
  let inits = 0
  const renders = { app: 0, plain: 0, reader: 0 }
  const Sidebar = Component.define({
    name: "Sidebar",
    model,
    message: SidebarMessage,
    restore,
    shares: { value: ({ model }) => model, receives: ["Toggled", "Boom"] }
  }).make({
    init: () => inits++ === 0,
    update: ($, message) => {
      if (message._tag === "Boom") throw new Error("boom")
      return !$.model
    }
  })
  const Toggle = Html.component({
    name: "Toggle",
    model: Schema.Null,
    message: SidebarMessage,
    reads: { sidebar: Sidebar }
  }).make({
    init: () => null,
    update: ($, message) => $.send(Sidebar, message),
    view: (h) => {
      renders.reader++
      return h.div(
        h.button.on("click", SidebarMessage.Toggled()).children("toggle"),
        h.button.on("click", SidebarMessage.Boom()).children("boom"),
        h.span(`sidebar:${h.reads.sidebar}`)
      )
    }
  })
  const Plain = Html.component({ name: "Plain", model: Schema.Null, message: Schema.Never }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      renders.plain++
      return h.section(Toggle(h, {}))
    }
  })
  const Shell = Html.component({ name: "App", model: Schema.Null, message: Schema.Never }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      renders.app++
      return h.main(Plain(h, {}))
    }
  })
  const App = Shell.pipe(Component.withProviders([Sidebar]))
  return { Sidebar, Toggle, Plain, Shell, App, renders, inits: () => inits }
}

const gated = () => {
  const state = { gate: Effect.void as Effect.Effect<void> }
  const schema = Schema.Boolean.pipe(Schema.decode({
    decode: SchemaGetter.transformEffect((value: boolean) => Effect.as(Effect.suspend(() => state.gate), value)),
    encode: SchemaGetter.passthrough()
  }))
  return { state, schema }
}

class Greeter extends Context.Service<Greeter, { readonly room: string }>()("test/Greeter") {}
const RoomsMessage = UiSchema.TaggedEnum({ Ask: {}, Shown: { room: Schema.String }, Hold: {} })
class Show extends Command.Service<Show>()("test/Show", { args: {}, success: RoomsMessage, invalidates: () => [] }) {
  static readonly layer = this.toLayer(
    Greeter.useSync((greeter) => () => Effect.succeed(RoomsMessage.Shown({ room: greeter.room })))
  )
}
const greeting = (room: string) => Show.layer.pipe(Layer.provide(Layer.succeed(Greeter, { room })))

/** A provider whose `init` and `Ask` run a Command against the host's services. */
const makeRooms = (events: Array<string>) => {
  const Hold = Command.make(
    "test/Hold",
    { args: {} },
    () => Effect.onInterrupt(Effect.never, () => Effect.sync(() => events.push("interrupted")))
  )
  const Rooms = Component.define({
    name: "Rooms",
    model: Schema.Array(Schema.String),
    message: RoomsMessage,
    shares: { value: ({ model }) => model, receives: ["Ask", "Hold"] }
  }).make({
    init: ($) => {
      events.push("init")
      return $.set([]).run(Show.make())
    },
    update: ($, message) =>
      RoomsMessage.match(message, {
        Ask: () => $.run(Show.make()),
        Hold: () => $.run(Hold.make().pipe(Command.asNoop)),
        Shown: ({ room }) => [...$.model, room]
      })
  })
  const Reader = Html.component({
    name: "Reader",
    model: Schema.Null,
    message: RoomsMessage,
    reads: { rooms: Rooms }
  }).make({
    init: () => null,
    update: ($, message) => message._tag === "Shown" ? $.model : $.send(Rooms, message),
    view: (h) =>
      h.div(
        h.button.on("click", RoomsMessage.Ask()).children("ask"),
        h.button.on("click", RoomsMessage.Hold()).children("hold"),
        h.span(`rooms:${h.reads.rooms.join("")}`)
      )
  })
  return { Rooms, Reader }
}

describe("Component.withProviders", () => {
  it.effect("a reader below the host reads and sends, only readers re-render, and no child path moves", () =>
    provideHost(Effect.gen(function*() {
      const { App, renders, Sidebar } = make()
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      assert.include(root.text(), "sidebar:true")
      const before = { ...renders }
      click(root, "toggle")
      yield* TestHost.settle
      assert.include(root.text(), "sidebar:false")
      assert.deepStrictEqual(renders, { ...before, reader: before.reader + 1 })
      const log = root.log()
      assert.deepStrictEqual(log.filter((entry) => entry._tag === "Mounted").map((entry) => entry.path), [
        "/App",
        "/App/Sidebar[%provider]",
        "/App/Plain[]",
        "/App/Plain[]/Toggle[]"
      ])
      const replay = Story.fromLog(Sidebar, log)
      assert.isUndefined(replay.divergence)
      assert.strictEqual(replay.model, false)
    })))

  it.effect("a provider that fails fails its host in shares, and the host's parent shows its fallback", () =>
    provideHost(Effect.gen(function*() {
      const { App } = make()
      const Outer = Html.component({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.article(App(h, { fallback: () => h.p("broken") }))
      })
      const root = yield* TestHost.mount(Outer, {})
      yield* TestHost.settle
      click(root, "boom")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "broken")
      assert.deepStrictEqual(
        root.log().flatMap((entry) => entry._tag === "Failed" ? [entry.path + " " + entry.in] : []),
        ["/Outer/App[]/Sidebar[%provider] update", "/Outer/App[] shares"]
      )
    })))

  it.effect("a provider's loading bound child is pending", () =>
    provideHost(Effect.gen(function*() {
      const Counter = Html.component({ name: "Counter", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.p("count")
      })
      const Lazy = Component.lazy("LazyCounter", () => new Promise<typeof Counter>(() => {}))
      const Loader = Component.define({
        name: "Loader",
        model: Schema.Null,
        message: Schema.Never,
        shares: () => 1,
        children: () => ({ counter: Component.child(Lazy, { key: "c" }) })
      }).make({ init: () => null, update: ($) => $.model })
      const { Shell, Sidebar } = make()
      const root = yield* TestHost.mount(Shell.pipe(Component.withProviders([Sidebar, Loader])), {})
      assert.deepStrictEqual(root.pending(), [
        { _tag: "Load", path: "/App/Loader[%provider]/LazyCounter[c]", name: "LazyCounter" }
      ])
    })))

  it.effect("the server ships a provider's Model at its path, and hydration adopts it", () =>
    Effect.gen(function*() {
      const { App } = make()
      const rendered = yield* HtmlServer.renderToHtml(App, {})
      assert.deepStrictEqual(Object.keys(rendered.state).filter((key) => key[0] === "/"), [
        "/App",
        "/App/Plain[]",
        "/App/Plain[]/Toggle[]",
        "/App/Sidebar[%provider]"
      ])
      const app = yield* container
      app.innerHTML = rendered.html
      const span = app.querySelector("span")
      const root = yield* HtmlHydrate.hydrateEffect(App, {}, app, rendered.state)
      yield* root.adopted
      // The client's `init` returns false: the text is the server's Model.
      assert.strictEqual(app.querySelector("span"), span)
      assert.strictEqual(span!.textContent, "sidebar:true")
      app.querySelector("button")!.click()
      yield* tick
      assert.strictEqual(app.querySelector("span")!.textContent, "sidebar:false")
    }).pipe(Effect.scoped))

  // Hydration adopts the server's Model whether or not history restores it.
  it.effect.each([undefined, false] as const)(
    "a root host waits for a provider's Model to decode before it mounts, restore %s",
    (restore) =>
      Effect.gen(function*() {
        const { schema, state } = gated()
        const { App } = make(schema, restore)
        const rendered = yield* HtmlServer.renderToHtml(App, {})
        const app = yield* container
        app.innerHTML = rendered.html
        const span = app.querySelector("span")
        const latch = yield* Deferred.make<void>()
        state.gate = Deferred.await(latch)
        const fiber = yield* Effect.forkScoped(HtmlHydrate.hydrateEffect(App, {}, app, rendered.state))
        yield* tick
        assert.strictEqual(span!.textContent, "sidebar:true")
        yield* Deferred.succeed(latch, undefined)
        const root = yield* Fiber.join(fiber)
        yield* root.adopted
        assert.strictEqual(app.querySelector("span"), span)
        assert.strictEqual(span!.textContent, "sidebar:true")
      }).pipe(Effect.scoped)
  )

  it.effect.each([undefined, false] as const)(
    "a child host keeps the server's nodes while a provider's Model decodes, restore %s",
    (restore) =>
      Effect.gen(function*() {
        const { schema, state } = gated()
        const { App } = make(schema, restore)
        const Outer = Html.component({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.article(App(h, {}))
        })
        const rendered = yield* HtmlServer.renderToHtml(Outer, {})
        const app = yield* container
        app.innerHTML = rendered.html
        const span = app.querySelector("span")
        const latch = yield* Deferred.make<void>()
        state.gate = Deferred.await(latch)
        const root = yield* HtmlHydrate.hydrateEffect(Outer, {}, app, rendered.state)
        yield* tick
        assert.strictEqual(app.querySelector("span"), span)
        assert.strictEqual(span!.textContent, "sidebar:true")
        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        assert.strictEqual(app.querySelector("span"), span)
        assert.strictEqual(span!.textContent, "sidebar:true")
        app.querySelector("button")!.click()
        yield* tick
        assert.strictEqual(app.querySelector("span")!.textContent, "sidebar:false")
      }).pipe(Effect.scoped)
  )

  it.effect("provide in either order gives a provider the host's services, and the host reads its own", () =>
    provideHost(Effect.gen(function*() {
      for (const order of ["provide outside", "providers outside"] as const) {
        const { Reader, Rooms } = makeRooms([])
        const Shell = Html.component({
          name: "App",
          model: Schema.Null,
          message: Schema.Never,
          reads: { rooms: Rooms }
        }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.main(h.b(`host:${h.reads.rooms.join("")}`), Reader(h, {}))
        })
        const inside = Shell.pipe(Component.withProviders([Rooms]), Component.provide(greeting("x")))
        // The types still ask for `Show` here: `provide` ran before the providers' requirements were added.
        const outside = Shell.pipe(Component.provide(greeting("x")), Component.withProviders([Rooms]))
        const App = order === "provide outside" ? inside : outside as unknown as typeof inside
        const root = yield* TestHost.mount(App, {})
        yield* TestHost.settle
        assert.include(root.text(), "host:x")
        assert.include(root.text(), "rooms:x")
        click(root, "ask")
        yield* TestHost.settle
        assert.include(root.text(), "host:xx")
        assert.include(root.text(), "rooms:xx")
      }
    })))

  it.effect("a keyed provide's new key starts the host's providers again on the new services", () =>
    provideHost(Effect.gen(function*() {
      const events: Array<string> = []
      const { Reader, Rooms } = makeRooms(events)
      const Shell = Html.component({
        name: "App",
        model: Schema.String,
        message: Schema.String,
        reads: { rooms: Rooms }
      })
        .make({
          init: () => "a",
          update: (_, room) => room,
          view: (h) => h.main(h.b(`host:${h.reads.rooms.join("")}`), Reader(h, {}))
        })
      const App = Shell.pipe(
        Component.withProviders([Rooms]),
        Component.provide({ key: (_: {}, model: string) => model, layer: greeting })
      )
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      click(root, "ask")
      click(root, "hold")
      yield* TestHost.settle
      assert.include(root.text(), "rooms:aa")
      root.send("b")
      yield* TestHost.settle
      // The host reads the new provider, not the one the swap closed.
      assert.include(root.text(), "host:b")
      assert.include(root.text(), "rooms:b")
      assert.deepStrictEqual(events, ["init", "interrupted", "init"])
      click(root, "ask")
      yield* TestHost.settle
      assert.include(root.text(), "host:bb")
      assert.include(root.text(), "rooms:bb")
    })))

  it.effect("a provider reads the ones listed before it, and an owner in the view wins below it", () =>
    Effect.gen(function*() {
      let inits = 0
      const Inc = UiSchema.TaggedEnum({ Inc: {} })
      const Count = Component.define({
        name: "Count",
        model: Schema.Number,
        message: Inc,
        shares: { value: ({ model }) => model, receives: ["Inc"] }
      }).make({ init: () => ++inits * 10, update: ($) => $.model + 1 })
      const Double = Component.define({
        name: "Double",
        model: Schema.Null,
        message: Schema.Never,
        reads: { count: Count },
        shares: ({ reads }) => reads.count * 2
      }).make({ init: () => null, update: ($) => $.model })
      const Reader = Html.component({
        name: "Reader",
        props: Schema.Struct({ id: Schema.String }),
        model: Schema.Null,
        message: Inc,
        reads: { count: Count, double: Double }
      }).make({
        init: () => null,
        update: ($, message) => $.send(Count, message),
        view: (h) =>
          h.button.id(h.props.id).on("click", Inc.Inc()).children(
            `${h.props.id}:${h.reads.count}:${h.reads.double} `
          )
      })
      const Panel = Html.component({ name: "Panel", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          h.section(
            Reader(h, { key: "outer", props: { id: "outer" } }),
            Count(h, { view: () => h.div(Reader(h, { key: "inner", props: { id: "inner" } })) })
          )
      }).pipe(Component.withProviders([Count, Double]))
      const App = Html.component({ name: "App", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.main(Panel(h, {}))
      })
      const rendered = yield* HtmlServer.renderToHtml(App, {})
      const app = yield* container
      app.innerHTML = rendered.html
      assert.strictEqual(app.textContent, "outer:10:20 inner:20:20 ")
      const root = yield* HtmlHydrate.hydrateEffect(App, {}, app, rendered.state)
      yield* root.adopted
      app.querySelector<HTMLButtonElement>("#inner")!.click()
      app.querySelector<HTMLButtonElement>("#outer")!.click()
      app.querySelector<HTMLButtonElement>("#outer")!.click()
      yield* tick
      assert.strictEqual(app.textContent, "outer:12:24 inner:21:24 ")
    }).pipe(Effect.scoped))
  it.effect("starts the providers of a later call first, and throws for two with one name", () =>
    provideHost(Effect.gen(function*() {
      const owner = (name: string) =>
        Component.define({ name, model: Schema.Number, message: Schema.Never, shares: ({ model }) => model })
          .make({ init: () => 10, update: ($) => $.model })
      const Count = owner("Count")
      const Double = Component.define({
        name: "Double",
        model: Schema.Null,
        message: Schema.Never,
        reads: { count: Count },
        shares: ({ reads }) => reads.count * 2
      }).make({ init: () => null, update: ($) => $.model })
      const Shell = Html.component({
        name: "App",
        model: Schema.Null,
        message: Schema.Never,
        reads: { count: Count, double: Double }
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.p(`${h.reads.count}:${h.reads.double}`)
      })
      const App = Shell.pipe(Component.withProviders([Double]), Component.withProviders([Count]))
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      assert.strictEqual(root.text(), "10:20")
      assert.throws(
        () => Shell.pipe(Component.withProviders([Count]), Component.withProviders([owner("Count")])),
        "Component.withProviders: two providers are named Count"
      )
    })))

  it.live("hot reload reloads a host instead of swapping it, and its providers come back from the snapshot", () =>
    Effect.gen(function*() {
      sessionStorage.clear()
      const { App, Shell, Sidebar } = make()
      const hooks = window as unknown as Record<symbol, any>
      const mounted = Effect.gen(function*() {
        const element = yield* container
        element.id = "app"
        yield* BrowserHost.mountEffect(App, {}, element)
        yield* tick
        return element
      })
      yield* Effect.scoped(Effect.gen(function*() {
        const element = yield* mounted
        element.querySelector("button")!.click()
        yield* tick
        assert.include(element.textContent, "sidebar:false")
        const Theme = Component.define({
          name: "Theme",
          model: Schema.Null,
          message: Schema.Never,
          shares: () => "dark"
        })
          .make({ init: () => null, update: ($) => $.model })
        // An edit that adds a provider can't swap in place: the running host never starts it.
        const next = { App: Shell.pipe(Component.withProviders([Sidebar, Theme])) }
        assert.isFalse(hooks[Symbol.for("effect/ui/hot/swap")]({ App }, next, ["App"]))
        hooks[Symbol.for("effect/ui/hot")]()
      }))
      // The reload mounts again: the client's `init` gives true, so the text is the snapshot's.
      const element = yield* Effect.scoped(Effect.map(mounted, (element) => element.textContent))
      assert.include(element, "sidebar:false")
    }))
})
