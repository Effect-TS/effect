// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer, Schema, SchemaGetter } from "effect"
import { Assert } from "effect/testing"
import { Command, Component, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import * as Kernel from "effect/ui/internal/kernel"
import * as runtime from "effect/ui/internal/runtime"
import * as sharedRun from "effect/ui/internal/sharedRun"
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
  const App = Shell.pipe(Component.provide([Sidebar]))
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

const SessionMessage = UiSchema.TaggedEnum({ Renamed: { name: Schema.String } })
const AppMessage = UiSchema.TaggedEnum({ Switched: {} })

/** A provider with required props, which the host gives from its props and Model. */
const makeSession = () => {
  const events: Array<string> = []
  const renders = { reader: 0 }
  const Session = Component.define({
    name: "Session",
    props: Schema.Struct({ user: Schema.String, tenant: Schema.String }),
    model: Schema.String,
    message: SessionMessage,
    shares: {
      value: ({ model, props }) => `${props.tenant}/${props.user}/${model}`,
      receives: ["Renamed"]
    }
  }).make({
    init: ($) => {
      events.push(`init:${$.props.tenant}/${$.props.user}`)
      return "anon"
    },
    update: (_, message) => message.name
  })
  const Reader = Html.component({
    name: "Reader",
    model: Schema.Null,
    message: SessionMessage,
    reads: { session: Session }
  }).make({
    init: () => null,
    update: ($, message) => $.send(Session, message),
    view: (h) => {
      renders.reader++
      return h.div(
        h.button.on("click", SessionMessage.Renamed({ name: "ann" })).children("rename"),
        h.span(`session:${h.reads.session}`)
      )
    }
  })
  const Shell = Html.component({
    name: "App",
    props: Schema.Struct({ user: Schema.String }),
    model: Schema.String,
    message: AppMessage
  }).make({
    init: () => "acme",
    update: () => "globex",
    view: (h) => h.main(h.button.on("click", AppMessage.Switched()).children("switch"), Reader(h, {}))
  })
  return { Session, Shell, events, renders }
}

describe("Component.provide with providers", () => {
  it.effect("a reader below the host reads and sends, only readers re-render, and no child path moves", () =>
    provideHost(Effect.gen(function*() {
      const { App, renders, Sidebar } = make()
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      Assert.includes(root.text(), "sidebar:true")
      const before = { ...renders }
      click(root, "toggle")
      yield* TestHost.settle
      Assert.includes(root.text(), "sidebar:false")
      Assert.equals(renders, { ...before, reader: before.reader + 1 })
      const log = root.log()
      Assert.equals(log.filter((entry) => entry._tag === "Mounted").map((entry) => entry.path), [
        "/App",
        "/App/Sidebar[%provider]",
        "/App/Plain[]",
        "/App/Plain[]/Toggle[]"
      ])
      const replay = Story.fromLog(Sidebar, log)
      Assert.isUndefined(replay.divergence)
      Assert.strictEquals(replay.model, false)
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
      Assert.strictEquals(root.text(), "broken")
      Assert.equals(
        root.log().flatMap((entry) => entry._tag === "Failed" ? [entry.path + " " + entry.in] : []),
        ["/Outer/App[]/Sidebar[%provider] update", "/Outer/App[] shares"]
      )
    })))

  // Hydration adopts the server's Model even with `restore: false`.
  it.effect.each(["root", "child"] as const)(
    "a %s host keeps the server's nodes while a provider's Model decodes",
    (place) =>
      Effect.gen(function*() {
        const { schema, state } = gated()
        const { App } = make(schema, false)
        const Outer = Html.component({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.article(App(h, {}))
        })
        const Root = place === "root" ? App : Outer
        const rendered = yield* HtmlServer.renderToHtml(Root, {})
        const app = yield* container
        app.innerHTML = rendered.html
        const span = app.querySelector("span")
        const latch = yield* Deferred.make<void>()
        state.gate = Deferred.await(latch)
        const fiber = yield* Effect.forkScoped(HtmlHydrate.hydrateEffect(Root, {}, app, rendered.state))
        yield* tick
        Assert.strictEquals(app.querySelector("span"), span)
        Assert.strictEquals(span!.textContent, "sidebar:true")
        yield* Deferred.succeed(latch, undefined)
        const root = yield* Fiber.join(fiber)
        yield* root.adopted
        Assert.strictEquals(app.querySelector("span"), span)
        app.querySelector("button")!.click()
        yield* tick
        Assert.strictEquals(app.querySelector("span")!.textContent, "sidebar:false")
      }).pipe(Effect.scoped)
  )

  it.effect("a Layer in any position gives a provider the host's services, and the host reads its own", () =>
    provideHost(Effect.gen(function*() {
      for (const order of ["same call", "provide outside", "providers outside"] as const) {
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
        const same = Component.provide(Shell, [Rooms, greeting("x")])
        const inside = Shell.pipe(Component.provide([Rooms]), Component.provide(greeting("x")))
        // The types still ask for `Show` here: the Layer was provided before the providers' requirements were added.
        const outside = Shell.pipe(Component.provide(greeting("x")), Component.provide([Rooms]))
        const App = order === "same call"
          ? same
          : order === "provide outside"
          ? inside
          : outside as unknown as typeof same
        const root = yield* TestHost.mount(App, {})
        yield* TestHost.settle
        Assert.includes(root.text(), "host:x")
        Assert.includes(root.text(), "rooms:x")
        click(root, "ask")
        yield* TestHost.settle
        Assert.includes(root.text(), "host:xx")
        Assert.includes(root.text(), "rooms:xx")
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
        Component.provide([Rooms]),
        Component.provide({ key: (_: {}, model: string) => model, layer: greeting })
      )
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      click(root, "ask")
      click(root, "hold")
      yield* TestHost.settle
      Assert.includes(root.text(), "rooms:aa")
      root.send("b")
      yield* TestHost.settle
      // The host reads the new provider, not the one the swap closed.
      Assert.includes(root.text(), "host:b")
      Assert.includes(root.text(), "rooms:b")
      Assert.equals(events, ["init", "interrupted", "init"])
      click(root, "ask")
      yield* TestHost.settle
      Assert.includes(root.text(), "host:bb")
      Assert.includes(root.text(), "rooms:bb")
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
      }).pipe(Component.provide([Count, Double]))
      const App = Html.component({ name: "App", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.main(Panel(h, {}))
      })
      const rendered = yield* HtmlServer.renderToHtml(App, {})
      const app = yield* container
      app.innerHTML = rendered.html
      Assert.strictEquals(app.textContent, "outer:10:20 inner:20:20 ")
      const root = yield* HtmlHydrate.hydrateEffect(App, {}, app, rendered.state)
      yield* root.adopted
      app.querySelector<HTMLButtonElement>("#inner")!.click()
      app.querySelector<HTMLButtonElement>("#outer")!.click()
      app.querySelector<HTMLButtonElement>("#outer")!.click()
      yield* tick
      Assert.strictEquals(app.textContent, "outer:12:24 inner:21:24 ")
    }).pipe(Effect.scoped))
  // The public lifecycle closes a host's providers together, so this closes one by hand.
  it.effect("closing one of a host's providers leaves the others its readers' owners", () =>
    provideHost(Effect.gen(function*() {
      const owner = (name: string) =>
        Component.define({ name, model: Schema.Number, message: Schema.Never, shares: ({ model }) => model })
          .make({ init: () => 1, update: ($) => $.model })
      const Second = owner("Second")
      const App = Html.component({ name: "App", model: Schema.Null, message: Schema.Never })
        .make({ init: () => null, update: ($) => $.model, view: (h) => h.p("app") })
        .pipe(Component.provide([owner("First"), Second]))
      const testHost = yield* TestHost.TestHost
      const root = yield* runtime.mount(App, {}, testHost.host.createElement("#app", {}))
      const host = root.instance as unknown as Kernel.Instance
      yield* TestHost.settle
      Kernel.close(host.hosted![0]!)
      Assert.equals(sharedRun.peek(host, Second.definition as never), { value: 1 })
    })))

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
      const App = Shell.pipe(Component.provide([Double]), Component.provide([Count]))
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      Assert.strictEquals(root.text(), "10:20")
      Assert.includes(
        Assert.throws(() => Shell.pipe(Component.provide([Count]), Component.provide([owner("Count")])), Error).message,
        "Component.provide: two providers are named Count"
      )
    })))

  it.effect("a provider takes props from the host's props and Model, at init and as they change", () =>
    provideHost(Effect.gen(function*() {
      const { Session, Shell, events, renders } = makeSession()
      const App = Component.provide(Shell, [{
        provider: Session,
        props: (props, model) => ({ user: props.user, tenant: model })
      }])
      const root = yield* TestHost.mount(App, { user: "u1" })
      yield* TestHost.settle
      click(root, "rename")
      yield* TestHost.settle
      Assert.includes(root.text(), "session:acme/u1/ann")

      // The provider keeps its Model and shares from the new props.
      root.setProps({ user: "u2" })
      yield* TestHost.settle
      Assert.includes(root.text(), "session:acme/u2/ann")
      click(root, "switch")
      yield* TestHost.settle
      Assert.includes(root.text(), "session:globex/u2/ann")

      // Props equal to the last ones change nothing.
      const before = renders.reader
      click(root, "switch")
      yield* TestHost.settle
      Assert.strictEquals(renders.reader, before)

      Assert.equals(events, ["init:acme/u1"])
      const log = root.log().flatMap((entry) =>
        "path" in entry && entry.path === "/App/Session[%provider]" ? [entry._tag] : []
      )
      Assert.equals(log, ["Mounted", "Update", "PropsChanged", "PropsChanged"])
    })))

  it.effect("a props function that throws fails its host in update", () =>
    provideHost(Effect.gen(function*() {
      const { Session, Shell } = makeSession()
      const App = Component.provide(Shell, [{
        provider: Session,
        props: (props, model) => {
          if (model === "globex") throw new Error("boom")
          return { user: props.user, tenant: model }
        }
      }])
      const Outer = Html.component({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.article(App(h, { props: { user: "u1" }, fallback: () => h.p("broken") }))
      })
      const root = yield* TestHost.mount(Outer, {})
      yield* TestHost.settle
      click(root, "switch")
      yield* TestHost.settle
      Assert.strictEquals(root.text(), "broken")
      Assert.equals(
        root.log().flatMap((entry) => entry._tag === "Failed" ? [entry.path + " " + entry.in] : []),
        ["/Outer/App[] update"]
      )
    })))

  it.effect("a keyed provide's new key gives the new props only to the provider that replaces the retiring one", () =>
    provideHost(Effect.gen(function*() {
      // Its Model starts as the tenant it was given, and it shares only while the two agree.
      const Tenant = Component.define({
        name: "Tenant",
        props: Schema.Struct({ tenant: Schema.String }),
        model: Schema.String,
        message: Schema.Never,
        shares: ({ model, props }) => {
          if (model !== props.tenant) throw new Error(`${model} was given ${props.tenant}`)
          return model
        }
      }).make({ init: ($) => $.props.tenant, update: ($) => $.model })
      const Shell = Html.component({
        name: "App",
        model: Schema.String,
        message: Schema.String,
        reads: { tenant: Tenant }
      }).make({ init: () => "a", update: (_, tenant) => tenant, view: (h) => h.p(`tenant:${h.reads.tenant}`) })
      const App = Shell.pipe(
        Component.provide([{ provider: Tenant, props: (_: {}, model: string) => ({ tenant: model }) }]),
        Component.provide({ key: (_: {}, model: string) => model, layer: () => Layer.empty })
      )
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      root.send("b")
      yield* TestHost.settle
      Assert.strictEquals(root.text(), "tenant:b")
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
        Assert.includes(element.textContent, "sidebar:false")
        const Theme = Component.define({
          name: "Theme",
          model: Schema.Null,
          message: Schema.Never,
          shares: () => "dark"
        })
          .make({ init: () => null, update: ($) => $.model })
        // An edit that adds a provider can't swap in place: the running host never starts it.
        const next = { App: Shell.pipe(Component.provide([Sidebar, Theme])) }
        Assert.isFalse(hooks[Symbol.for("effect/ui/hot/swap")]({ App }, next, ["App"]))
        hooks[Symbol.for("effect/ui/hot")]()
      }))
      // The reload mounts again: the client's `init` gives true, so the text is the snapshot's.
      const element = yield* Effect.scoped(Effect.map(mounted, (element) => element.textContent))
      Assert.includes(element, "sidebar:false")
    }))
})
