import { Context, Effect, Layer, Schema, type Scope } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { describe, expect, it } from "tstyche"

const SidebarMessage = UiSchema.TaggedEnum({ Toggled: {} })

const Sidebar = Component.define({
  name: "Sidebar",
  model: Schema.Struct({ collapsed: Schema.Boolean }),
  message: SidebarMessage,
  shares: { value: ({ model }) => model, receives: ["Toggled"] }
}).make({
  init: () => ({ collapsed: false }),
  update: ($) => ({ collapsed: !$.model.collapsed })
})

const Theme = Component.define({
  name: "Theme",
  props: Schema.Struct({ initial: Schema.optional(Schema.String) }),
  model: Schema.String,
  message: Schema.Never,
  reads: { sidebar: Sidebar },
  shares: ({ model, reads }) => (reads.sidebar.collapsed ? "narrow " : "") + model
}).make({ init: () => "dark", update: ($) => $.model })

const Session = Component.define({
  name: "Session",
  props: Schema.Struct({ user: Schema.String, tenant: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  shares: ({ props }) => props.user
}).make({ init: () => null, update: ($) => $.model })

const Plain = Component.define({ name: "Plain", model: Schema.Null, message: Schema.Never })
  .make({ init: () => null, update: ($) => $.model, parts: () => ({}) })

const Reader = Html.component({
  name: "Reader",
  model: Schema.Null,
  message: SidebarMessage,
  reads: { sidebar: Sidebar, theme: Theme }
}).make({
  init: () => null,
  update: ($, message) => $.send(Sidebar, message),
  view: (h) => h.div(h.reads.theme + String(h.reads.sidebar.collapsed))
})

const Shell = Html.component({
  name: "Shell",
  model: Schema.Null,
  message: Schema.Never,
  reads: { sidebar: Sidebar }
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(Reader(h, {}))
})

const Empty = Html.component({ name: "Empty", model: Schema.Null, message: Schema.Never })
  .make({ init: () => null, update: ($) => $.model, view: (h) => h.div() })

const PropsShell = Html.component({
  name: "Shell",
  props: Schema.Struct({ user: Schema.String }),
  model: Schema.String,
  message: Schema.Never,
  reads: { session: Session, sidebar: Sidebar }
}).make({
  init: () => "acme",
  update: ($) => $.model,
  view: (h) => h.div(h.reads.session)
})

describe("Component.provide with providers", () => {
  it("removes what the listed providers share, each from the ones listed before it", () => {
    const App = Shell.pipe(Component.provide([Sidebar, Theme]))
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect(Component.provide(Shell, [Sidebar, Theme])).type.toBe<typeof App>()
    expect(BrowserHost.mountEffect(App, {}, document.body)).type.toBeAssignableTo<
      Effect.Effect<unknown, never, Scope.Scope>
    >()
    const missing = Shell.pipe(Component.provide([Sidebar]))
    expect<Component.Requirements<typeof missing>>().type.toBe<Component.Shared<"Theme">>()
    const reversed = Shell.pipe(Component.provide([Theme, Sidebar]))
    expect<Component.Requirements<typeof reversed>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("provides only what every member of a union entry or list shares", () => {
    const flag = Math.random() > 0.5
    const entry = Shell.pipe(Component.provide([flag ? Sidebar : Theme]))
    expect<Component.Requirements<typeof entry>>().type.toBe<
      Component.Shared<"Sidebar"> | Component.Shared<"Theme">
    >()
    const list = Shell.pipe(Component.provide(flag ? [Sidebar, Theme] as const : [Theme, Sidebar] as const))
    expect<Component.Requirements<typeof list>>().type.toBe<Component.Shared<"Sidebar">>()
    // Readers find an owner by its key, so two owners with the same key are interchangeable.
    const Collapsed = Schema.Struct({ collapsed: Schema.Boolean })
    const SidebarKey = Component.sharedKey({
      name: "Sidebar",
      schema: Collapsed,
      message: SidebarMessage,
      receives: ["Toggled"]
    })
    const keyed = (collapsed: boolean) =>
      Component.define({
        name: "Sidebar",
        model: Collapsed,
        message: SidebarMessage,
        shares: { key: SidebarKey, value: ({ model }) => model, schema: Collapsed, receives: ["Toggled"] }
      }).make({ init: () => ({ collapsed }), update: ($) => $.model })
    const KeyedShell = Html.component({
      name: "Shell",
      model: Schema.Null,
      message: Schema.Never,
      reads: { sidebar: SidebarKey }
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.div(String(h.reads.sidebar.collapsed))
    })
    const same = KeyedShell.pipe(Component.provide([flag ? keyed(false) : keyed(true)]))
    expect<Component.Requirements<typeof same>>().type.toBe<never>()
  })

  it("keeps what the providers of a widened array require", () => {
    const providers: ReadonlyArray<typeof Theme> = [Theme]
    const App = Empty.pipe(Component.provide(providers))
    expect<Component.Requirements<typeof App>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("keeps each component of a union to its own requirements", () => {
    const either = Math.random() > 0.5 ? Empty : Reader
    expect(Component.provide(either, Layer.empty)).type.toBeAssignableTo<
      Component.Provided<typeof Empty, never, never> | Component.Provided<typeof Reader, never, never>
    >()
    expect(Component.provide(either, [Sidebar])).type.toBeAssignableTo<
      Component.ProvidedList<typeof Empty, [typeof Sidebar]> | Component.ProvidedList<typeof Reader, [typeof Sidebar]>
    >()
  })

  it("rejects a duplicate, required props, a non-owner and a lazy host", () => {
    const flag = Math.random() > 0.5
    expect(Component.provide).type.not.toBeCallableWith([Sidebar, Sidebar])
    expect(Component.provide).type.not.toBeCallableWith([Session])
    expect(Component.provide).type.not.toBeCallableWith([Plain])
    expect(Component.provide).type.not.toBeCallableWith([flag ? Sidebar : Plain])
    expect(Component.provide).type.not.toBeCallableWith([flag ? Sidebar : Session])
    expect(Component.provide).type.not.toBeCallableWith(flag ? [Sidebar] as const : [Session] as const)
    const LazyShell = Component.lazy("Shell", () => Promise.resolve(Shell))
    expect(Component.provide).type.not.toBeCallableWith(LazyShell, [Sidebar])
    const named = (name: string) =>
      Component.define({ name, model: Schema.Null, message: Schema.Never, shares: () => 1 })
        .make({ init: () => null, update: ($) => $.model })
    expect(Component.provide).type.toBeCallableWith([named("A"), named("B")])
  })
})

describe("Component.provide with provider props", () => {
  it("infers a props function's parameters, and discharges its provider", () => {
    const App = Component.provide(PropsShell, [
      Sidebar,
      { provider: Session, props: (props, model) => ({ user: props.user, tenant: model }) }
    ])
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect<Component.Props<typeof App>>().type.toBe<{ readonly user: string }>()
    const curried = PropsShell.pipe(Component.provide([
      Sidebar,
      {
        provider: Session,
        props: (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })
      }
    ]))
    expect<Component.Requirements<typeof curried>>().type.toBe<never>()
  })

  it("rejects props functions that don't fit the host or the provider", () => {
    const hosting = Component.provide([
      {
        provider: Session,
        props: (props: { readonly nope: string }, model: string) => ({ user: props.nope, tenant: model })
      }
    ])
    expect(hosting).type.not.toBeCallableWith(PropsShell)
    expect(Component.provide).type.not.toBeCallableWith(PropsShell, [Session])
    expect(Component.provide).type.not.toBeCallableWith(PropsShell, [
      { provider: Session, props: (props: { readonly user: string }) => ({ user: props.user }) }
    ])
    expect(Component.provide).type.not.toBeCallableWith(PropsShell, [
      Plain,
      {
        provider: Session,
        props: (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })
      }
    ])
    expect(Component.provide).type.not.toBeCallableWith(PropsShell, [Sidebar, { provider: Sidebar, props: () => ({}) }])
  })

  it("a props function for a union entry gives props every member takes", () => {
    const ById = Component.define({
      name: "ById",
      props: Schema.Struct({ id: Schema.String }),
      model: Schema.Null,
      message: Schema.Never,
      shares: ({ props }) => props.id
    }).make({ init: () => null, update: ($) => $.model })
    const ByAmount = Component.define({
      name: "ByAmount",
      props: Schema.Struct({ amount: Schema.Number }),
      model: Schema.Null,
      message: Schema.Never,
      shares: ({ props }) => props.amount
    }).make({ init: () => null, update: ($) => $.model })
    const flag = Math.random() > 0.5
    expect(Component.provide).type.not.toBeCallableWith(PropsShell, [
      { provider: flag ? ById : ByAmount, props: () => ({ id: "a" }) }
    ])
    expect(Component.provide).type.toBeCallableWith(PropsShell, [
      flag ? { provider: ById, props: () => ({ id: "a" }) } : { provider: ByAmount, props: () => ({ amount: 1 }) }
    ])
  })
})

class Load extends Command.Service<Load>()("test/Load", { args: {}, success: Schema.Void }) {
  static readonly layer = this.toLayer(() => Effect.void)
}

const Loaded = Component.define({ name: "Loaded", model: Schema.Null, message: Schema.Never, shares: () => 1 })
  .make({ init: ($) => $.set(null).run(Load.make().pipe(Command.asNoop)), update: ($) => $.model })

class Failing extends Context.Service<Failing, {}>()("Failing") {
  static readonly layer = Layer.effect(Failing, Effect.fail("boom" as const))
}

type Repeat<A, N extends number, T extends ReadonlyArray<A> = []> = T["length"] extends N ? T : Repeat<A, N, [...T, A]>

describe("Component.provide with Layers and providers", () => {
  it("keeps what a provider requires when only another list of a union provides it", () => {
    const flag = Math.random() > 0.5
    const App = Component.provide(Empty, flag ? [Loaded] as const : [Load.layer] as const)
    const hosted = Component.provide(Empty, [Loaded])
    expect<Component.Requirements<typeof App>>().type.toBe<Component.Requirements<typeof hosted>>()
    expect<Component.Requirements<typeof hosted>>().type.toBe<Load>()
  })

  it("discharges only what every Layer an entry may be provides", () => {
    const flag = Math.random() > 0.5
    const App = Component.provide(Empty, [Loaded, flag ? Load.layer : Layer.succeed(Failing, {})])
    expect<Component.Requirements<typeof App>>().type.toBe<Load>()
    const both = Component.provide(Empty, [
      Loaded,
      flag ? Load.layer : Layer.merge(Load.layer, Layer.succeed(Failing, {}))
    ])
    expect<Component.Requirements<typeof both>>().type.toBe<never>()
  })

  it("discharges only what a required position provides, since a spread may be empty", () => {
    const layers: ReadonlyArray<typeof Load.layer> = []
    const spread = Component.provide(Empty, [Loaded, ...layers])
    expect<Component.Requirements<typeof spread>>().type.toBe<Load>()
    const after = Component.provide(Empty, [Loaded, ...layers, Load.layer])
    expect<Component.Requirements<typeof after>>().type.toBe<never>()
    const before = Component.provide(Empty, [Load.layer, ...layers, Loaded])
    expect<Component.Requirements<typeof before>>().type.toBe<never>()
  })

  it("checks a long list of Layers", () => {
    const layers = [] as unknown as Repeat<typeof Load.layer, 60>
    const App = Component.provide(Empty, [Loaded, ...layers])
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
  })

  it("reads providers listed with props in ProvidedList", () => {
    const entries = [{ provider: Loaded, props: () => ({}) }] as const
    expect<Component.Requirements<Component.ProvidedList<typeof Empty, typeof entries>>>().type.toBe<Load>()
  })

  it("discharges what a provider requires with a Layer listed anywhere", () => {
    const App = Component.provide(Empty, [Loaded, Load.layer])
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect(Empty.pipe(Component.provide([Load.layer, Loaded]))).type.toBe<typeof App>()
    const withProps = Component.provide(PropsShell, [
      Load.layer,
      Sidebar,
      { provider: Session, props: (props, model) => ({ user: props.user, tenant: model }) }
    ])
    expect<Component.Requirements<typeof withProps>>().type.toBe<never>()
  })

  it("requires onFailure when a listed Layer can fail", () => {
    const App = Component.provide(Reader, [Failing.layer, Sidebar, Theme], {
      onFailure: () => SidebarMessage.Toggled()
    })
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect(Component.provide).type.not.toBeCallableWith(Reader, [Failing.layer, Sidebar, Theme])
    expect(Component.provide).type.not.toBeCallableWith([Failing.layer, Sidebar])
    expect(Component.provide).type.not.toBeCallableWith([
      Failing.layer,
      {
        provider: Session,
        props: (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })
      }
    ])
  })

  it("rejects a provider outside a list", () => {
    expect(Component.provide).type.not.toBeCallableWith(Shell, Sidebar)
    expect(Component.provide).type.not.toBeCallableWith(Sidebar)
  })
})
