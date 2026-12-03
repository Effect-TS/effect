import { type Effect, Layer, Schema, type Scope } from "effect"
import { Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { describe, expect, it } from "tstyche"

const SidebarMessage = UiSchema.TaggedEnum({ Toggled: {} })

// Defined with `Component.define` and no `elements`: one definition for every host.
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

const Required = Component.define({
  name: "Required",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  shares: () => 1
}).make({ init: () => null, update: ($) => $.model })

const Plain = Component.define({ name: "Plain", model: Schema.Null, message: Schema.Never })
  .make({ init: () => null, update: ($) => $.model, parts: () => ({}) })

describe("Component.withProviders", () => {
  it("removes what the providers share from the host's requirements", () => {
    expect<Component.Requirements<typeof Shell>>().type.toBe<
      Component.Shared<"Sidebar"> | Component.Shared<"Theme">
    >()
    const App = Shell.pipe(Component.withProviders([Sidebar, Theme]))
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect<Component.Model<typeof App>>().type.toBe<null>()
    expect(Component.withProviders(Shell, [Sidebar, Theme])).type.toBe<typeof App>()
    expect(BrowserHost.mountEffect(App, {}, document.body)).type.toBeAssignableTo<
      Effect.Effect<unknown, never, Scope.Scope>
    >()
  })

  it("leaves a provider that isn't listed required at the mount", () => {
    const App = Shell.pipe(Component.withProviders([Sidebar]))
    expect<Component.Requirements<typeof App>>().type.toBe<Component.Shared<"Theme">>()
  })

  it("lets a provider read only the ones listed before it", () => {
    const App = Shell.pipe(Component.withProviders([Theme, Sidebar]))
    expect<Component.Requirements<typeof App>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("provides only what every owner of a union entry shares", () => {
    const either = (flag: boolean) => Shell.pipe(Component.withProviders([flag ? Sidebar : Theme]))
    expect<Component.Requirements<ReturnType<typeof either>>>().type.toBe<
      Component.Shared<"Sidebar"> | Component.Shared<"Theme">
    >()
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
    const Wide = keyed(false)
    const Narrow = keyed(true)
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
    const same = (flag: boolean) => KeyedShell.pipe(Component.withProviders([flag ? Wide : Narrow]))
    expect<Component.Requirements<ReturnType<typeof same>>>().type.toBe<never>()
  })

  it("leaves what either list of a conditional list doesn't provide", () => {
    const either = (flag: boolean) => {
      const providers = flag ? [Sidebar] as const : [Theme] as const
      return Shell.pipe(Component.withProviders(providers))
    }
    expect<Component.Requirements<ReturnType<typeof either>>>().type.toBe<
      Component.Shared<"Sidebar"> | Component.Shared<"Theme">
    >()
    // Theme reads Sidebar, so listed first it needs Sidebar from above.
    const ordered = (flag: boolean) => {
      const providers = flag ? [Sidebar, Theme] as const : [Theme, Sidebar] as const
      return Shell.pipe(Component.withProviders(providers))
    }
    expect<Component.Requirements<ReturnType<typeof ordered>>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("keeps what the providers of a widened array require", () => {
    const Empty = Html.component({ name: "Empty", model: Schema.Null, message: Schema.Never })
      .make({ init: () => null, update: ($) => $.model, view: (h) => h.div() })
    const providers: ReadonlyArray<typeof Theme> = [Theme]
    const App = Empty.pipe(Component.withProviders(providers))
    expect<Component.Requirements<typeof App>>().type.toBe<Component.Shared<"Sidebar">>()
  })

  it("keeps each component of a union to its own requirements", () => {
    const Empty = Html.component({ name: "Empty", model: Schema.Null, message: Schema.Never })
      .make({ init: () => null, update: ($) => $.model, view: (h) => h.div() })
    const either = Math.random() > 0.5 ? Empty : Reader
    expect(Component.provide(either, Layer.empty)).type.toBeAssignableTo<
      Component.Provided<typeof Empty, never, never> | Component.Provided<typeof Reader, never, never>
    >()
    expect(Component.withProviders(either, [Sidebar])).type.toBeAssignableTo<
      Component.Hosting<typeof Empty, [typeof Sidebar]> | Component.Hosting<typeof Reader, [typeof Sidebar]>
    >()
  })

  it("rejects a duplicate, required props, and a component that isn't an owner", () => {
    expect(Component.withProviders).type.not.toBeCallableWith([Sidebar, Sidebar])
    expect(Component.withProviders).type.not.toBeCallableWith([Required])
    expect(Component.withProviders).type.not.toBeCallableWith([Plain])
    expect(Component.withProviders).type.toBeCallableWith([Sidebar, Theme])
  })

  it("rejects a union entry with any member that can't be a provider", () => {
    const flag = Math.random() > 0.5
    expect(Component.withProviders).type.not.toBeCallableWith([flag ? Sidebar : Plain])
    expect(Component.withProviders).type.not.toBeCallableWith([flag ? Sidebar : Required])
    expect(Component.withProviders).type.toBeCallableWith([flag ? Sidebar : Theme])
  })

  it("takes two providers whose names are widened to string", () => {
    const named = (name: string) =>
      Component.define({ name, model: Schema.Null, message: Schema.Never, shares: () => 1 })
        .make({ init: () => null, update: ($) => $.model })
    expect(Component.withProviders).type.toBeCallableWith([named("A"), named("B")])
  })

  it("rejects a lazy host", () => {
    const LazyShell = Component.lazy("Shell", () => Promise.resolve(Shell))
    expect(Component.withProviders).type.not.toBeCallableWith(LazyShell, [Sidebar])
  })
})
