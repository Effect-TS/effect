// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import { Locator, TestHost } from "effect/ui/testing"

const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 30)))
const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

const provideHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()))
const click = (root: { readonly get: (locator: Locator.Locator) => unknown }, text: string) =>
  Locator.fire(root.get(Locator.text(text, { exact: true })) as never, "click")

const SessionMessage = UiSchema.TaggedEnum({ Renamed: { name: Schema.String } })
const AppMessage = UiSchema.TaggedEnum({ Switched: {} })

const make = () => {
  let inits = 0
  const events: Array<string> = []
  const renders = { app: 0, reader: 0 }
  // Required props: only hostable with the props the host gives it.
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
      return inits++ === 0 ? "anon" : "again"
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
    view: (h) => {
      renders.app++
      return h.main(h.button.on("click", AppMessage.Switched()).children("switch"), Reader(h, {}))
    }
  })
  const App = Component.withProviders(Shell, [[Session, (props, model) => ({ user: props.user, tenant: model })]])
  return { Session, Reader, Shell, App, events, renders }
}

describe("Component.withProviders props", () => {
  it.effect("a provider takes props from the host's props and Model, at init and as they change", () =>
    provideHost(Effect.gen(function*() {
      const { Shell, Session, events, renders } = make()
      const App = Component.withProviders(Shell, [
        [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
      ])
      const root = yield* TestHost.mount(App, { user: "u1" })
      yield* TestHost.settle
      assert.include(root.text(), "session:acme/u1/anon")
      click(root, "rename")
      yield* TestHost.settle
      assert.include(root.text(), "session:acme/u1/ann")

      // The host's props change: the provider keeps its Model and shares from the new props.
      let before = { ...renders }
      root.setProps({ user: "u2" })
      yield* TestHost.settle
      assert.include(root.text(), "session:acme/u2/ann")
      assert.strictEqual(renders.reader, before.reader + 1)

      // The host's Model changes.
      before = { ...renders }
      click(root, "switch")
      yield* TestHost.settle
      assert.include(root.text(), "session:globex/u2/ann")
      assert.strictEqual(renders.reader, before.reader + 1)

      // Props equal to the last ones change nothing.
      before = { ...renders }
      click(root, "switch")
      yield* TestHost.settle
      assert.strictEqual(renders.reader, before.reader)

      assert.deepStrictEqual(events, ["init:acme/u1"])
      const log = root.log().filter((entry) => "path" in entry && entry.path === "/App/Session[%provider]").map((
        entry
      ) => entry._tag)
      assert.deepStrictEqual(log, ["Mounted", "Update", "PropsChanged", "PropsChanged"])
    })))

  it.effect("the curried form, and a list mixing both kinds of entry", () =>
    provideHost(Effect.gen(function*() {
      const { Shell, Session } = make()
      const Flag = Component.define({
        name: "Flag",
        model: Schema.Boolean,
        message: Schema.Never,
        shares: ({ model }) => model
      }).make({ init: () => true, update: ($) => $.model })
      const App = Shell.pipe(Component.withProviders([
        Flag,
        [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
      ]))
      const root = yield* TestHost.mount(App, { user: "u1" })
      yield* TestHost.settle
      assert.include(root.text(), "session:acme/u1/anon")
    })))

  it.effect("a props function that throws fails its host in update, at init or after an update", () =>
    provideHost(Effect.gen(function*() {
      const { Shell, Session } = make()
      const failing = (at: string) =>
        Component.withProviders(Shell, [[Session, (props, model) => {
          if (model === at) throw new Error("boom")
          return { user: props.user, tenant: model }
        }]])
      const outer = (App: ReturnType<typeof failing>) =>
        Html.component({ name: "Outer", model: Schema.Null, message: Schema.Never }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.article(App(h, { props: { user: "u1" }, fallback: () => h.p("broken") }))
        })
      const failed = (root: TestHost.TestRoot<unknown, never, unknown>) =>
        root.log().flatMap((entry) => entry._tag === "Failed" ? [entry.path + " " + entry.in] : [])

      const atInit = yield* TestHost.mount(outer(failing("acme")), {})
      yield* TestHost.settle
      assert.strictEqual(atInit.text(), "broken")
      assert.deepStrictEqual(failed(atInit), ["/Outer/App[] update"])

      const later = yield* TestHost.mount(outer(failing("globex")), {})
      yield* TestHost.settle
      assert.include(later.text(), "session:acme/u1/anon")
      click(later, "switch")
      yield* TestHost.settle
      assert.strictEqual(later.text(), "broken")
      assert.deepStrictEqual(failed(later), ["/Outer/App[] update"])
    })))

  it.effect("hydration adopts the server's Model of a provider with props, and the host's changes still reach it", () =>
    Effect.gen(function*() {
      const { App } = make()
      const rendered = yield* HtmlServer.renderToHtml(App, { user: "u1" })
      assert.isTrue(Object.hasOwn(rendered.state, "/App/Session[%provider]"))
      const app = yield* container
      app.innerHTML = rendered.html
      const span = app.querySelector("span")
      const root = yield* HtmlHydrate.hydrateEffect(App, { user: "u1" }, app, rendered.state)
      yield* root.adopted
      // The client's `init` would give "again": the text is the server's Model.
      assert.strictEqual(app.querySelector("span"), span)
      assert.strictEqual(span!.textContent, "session:acme/u1/anon")
      ;[...app.querySelectorAll("button")].find((button) => button.textContent === "switch")!.click()
      yield* tick
      assert.strictEqual(app.querySelector("span")!.textContent, "session:globex/u1/anon")
    }).pipe(Effect.scoped))

  it.live("hot reload brings a provider with props back from the snapshot", () =>
    Effect.gen(function*() {
      sessionStorage.clear()
      const { App } = make()
      const mounted = Effect.gen(function*() {
        const element = yield* container
        element.id = "app"
        yield* BrowserHost.mountEffect(App, { user: "u1" }, element)
        yield* tick
        return element
      })
      yield* Effect.scoped(Effect.gen(function*() {
        const element = yield* mounted
        ;[...element.querySelectorAll("button")].find((button) => button.textContent === "rename")!.click()
        yield* tick
        assert.include(element.textContent, "session:acme/u1/ann")
        ;(window as unknown as Record<symbol, any>)[Symbol.for("effect/ui/hot")]()
      }))
      // The reload mounts again: the client's `init` gives "again", so the text is the snapshot's.
      const text = yield* Effect.scoped(Effect.map(mounted, (element) => element.textContent))
      assert.include(text, "session:acme/u1/ann")
    }))

  it.effect("two calls with props: the later call's providers start first, and each takes its own props", () =>
    provideHost(Effect.gen(function*() {
      const owner = (name: string) =>
        Component.define({
          name,
          props: Schema.Struct({ label: Schema.String }),
          model: Schema.Null,
          message: Schema.Never,
          shares: ({ props }) => props.label
        }).make({ init: () => null, update: ($) => $.model })
      const Inner = owner("Inner")
      const Outer = owner("Outer")
      const Shell = Html.component({
        name: "App",
        props: Schema.Struct({ user: Schema.String }),
        model: Schema.Number,
        message: AppMessage,
        reads: { inner: Inner, outer: Outer }
      }).make({
        init: () => 0,
        update: ($) => $.model + 1,
        view: (h) =>
          h.main(
            h.button.on("click", AppMessage.Switched()).children("switch"),
            h.p(`${h.reads.inner}|${h.reads.outer}`)
          )
      })
      const App = Component.withProviders(
        Component.withProviders(Shell, [[Inner, (props, model) => ({ label: `in:${props.user}:${model}` })]]),
        [[Outer, (props, model) => ({ label: `out:${props.user}:${model}` })]]
      )
      const root = yield* TestHost.mount(App, { user: "u1" })
      yield* TestHost.settle
      assert.include(root.text(), "in:u1:0|out:u1:0")
      click(root, "switch")
      yield* TestHost.settle
      assert.include(root.text(), "in:u1:1|out:u1:1")
      root.setProps({ user: "u2" })
      yield* TestHost.settle
      assert.include(root.text(), "in:u2:1|out:u2:1")
      assert.deepStrictEqual(
        root.log().filter((entry) => entry._tag === "Mounted").map((entry) => entry.path),
        ["/App", "/App/Outer[%provider]", "/App/Inner[%provider]"]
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
        Component.withProviders([[Tenant, (_: {}, model: string) => ({ tenant: model })]]),
        Component.provide({ key: (_: {}, model: string) => model, layer: () => Layer.empty })
      )
      const root = yield* TestHost.mount(App, {})
      yield* TestHost.settle
      assert.include(root.text(), "tenant:a")
      root.send("b")
      yield* TestHost.settle
      assert.include(root.text(), "tenant:b")
    })))
})
