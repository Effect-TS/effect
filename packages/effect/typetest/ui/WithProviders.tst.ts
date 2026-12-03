import { type Effect, Layer, Schema, type Scope } from "effect"
import { Component, UiSchema } from "effect/ui"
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

describe("Component.withProviders", () => {
  it("removes what the listed providers share, each from the ones listed before it", () => {
    const App = Shell.pipe(Component.withProviders([Sidebar, Theme]))
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect(Component.withProviders(Shell, [Sidebar, Theme])).type.toBe<typeof App>()
    expect(BrowserHost.mountEffect(App, {}, document.body)).type.toBeAssignableTo<
      Effect.Effect<unknown, never, Scope.Scope>
    >()
    const missing = Shell.pipe(Component.withProviders([Sidebar]))
    expect<Component.Requirements<typeof missing>>().type.toBe<Component.Shared<"Theme">>()
    const reversed = Shell.pipe(Component.withProviders([Theme, Sidebar]))
    expect<Component.Requirements<typeof reversed>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("provides only what every member of a union entry or list shares", () => {
    const flag = Math.random() > 0.5
    const entry = Shell.pipe(Component.withProviders([flag ? Sidebar : Theme]))
    expect<Component.Requirements<typeof entry>>().type.toBe<
      Component.Shared<"Sidebar"> | Component.Shared<"Theme">
    >()
    const list = Shell.pipe(Component.withProviders(flag ? [Sidebar, Theme] as const : [Theme, Sidebar] as const))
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
    const same = KeyedShell.pipe(Component.withProviders([flag ? keyed(false) : keyed(true)]))
    expect<Component.Requirements<typeof same>>().type.toBe<never>()
  })

  it("keeps what the providers of a widened array require", () => {
    const providers: ReadonlyArray<typeof Theme> = [Theme]
    const App = Empty.pipe(Component.withProviders(providers))
    expect<Component.Requirements<typeof App>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("keeps each component of a union to its own requirements", () => {
    const either = Math.random() > 0.5 ? Empty : Reader
    expect(Component.provide(either, Layer.empty)).type.toBeAssignableTo<
      Component.Provided<typeof Empty, never, never> | Component.Provided<typeof Reader, never, never>
    >()
    expect(Component.withProviders(either, [Sidebar])).type.toBeAssignableTo<
      Component.Hosting<typeof Empty, [typeof Sidebar]> | Component.Hosting<typeof Reader, [typeof Sidebar]>
    >()
  })

  it("rejects a duplicate, required props, a non-owner and a lazy host", () => {
    const flag = Math.random() > 0.5
    expect(Component.withProviders).type.not.toBeCallableWith([Sidebar, Sidebar])
    expect(Component.withProviders).type.not.toBeCallableWith([Session])
    expect(Component.withProviders).type.not.toBeCallableWith([Plain])
    expect(Component.withProviders).type.not.toBeCallableWith([flag ? Sidebar : Plain])
    expect(Component.withProviders).type.not.toBeCallableWith([flag ? Sidebar : Session])
    expect(Component.withProviders).type.not.toBeCallableWith(flag ? [Sidebar] as const : [Session] as const)
    const LazyShell = Component.lazy("Shell", () => Promise.resolve(Shell))
    expect(Component.withProviders).type.not.toBeCallableWith(LazyShell, [Sidebar])
    const named = (name: string) =>
      Component.define({ name, model: Schema.Null, message: Schema.Never, shares: () => 1 })
        .make({ init: () => null, update: ($) => $.model })
    expect(Component.withProviders).type.toBeCallableWith([named("A"), named("B")])
  })
})

describe("Component.withProviders props", () => {
  it("infers a props function's parameters, and discharges its provider", () => {
    const App = Component.withProviders(PropsShell, [
      Sidebar,
      [Session, (props, model) => ({ user: props.user, tenant: model })]
    ])
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect<Component.Props<typeof App>>().type.toBe<{ readonly user: string }>()
    const curried = PropsShell.pipe(Component.withProviders([
      Sidebar,
      [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
    ]))
    expect<Component.Requirements<typeof curried>>().type.toBe<never>()
  })

  it("rejects props functions that don't fit the host or the provider", () => {
    const hosting = Component.withProviders([
      [Session, (props: { readonly nope: string }, model: string) => ({ user: props.nope, tenant: model })]
    ])
    expect(hosting).type.not.toBeCallableWith(PropsShell)
    expect(Component.withProviders).type.not.toBeCallableWith(PropsShell, [Session])
    expect(Component.withProviders).type.not.toBeCallableWith(PropsShell, [
      [Session, (props: { readonly user: string }) => ({ user: props.user })]
    ])
    expect(Component.withProviders).type.not.toBeCallableWith(PropsShell, [
      Plain,
      [Session, (props: { readonly user: string }, model: string) => ({ user: props.user, tenant: model })]
    ])
    expect(Component.withProviders).type.not.toBeCallableWith(PropsShell, [Sidebar, [Sidebar, () => ({})]])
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
    expect(Component.withProviders).type.not.toBeCallableWith(PropsShell, [
      [flag ? ById : ByAmount, () => ({ id: "a" })]
    ])
    expect(Component.withProviders).type.toBeCallableWith(PropsShell, [
      flag ? [ById, () => ({ id: "a" })] as const : [ByAmount, () => ({ amount: 1 })] as const
    ])
  })
})
