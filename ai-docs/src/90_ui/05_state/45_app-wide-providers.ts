/**
 * @title App-wide state with Component.withProviders
 *
 * Host owners the whole app reads on the root with
 * `Component.withProviders`, instead of wrapping the root's view in them.
 */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Story } from "effect/ui/testing"

export const SidebarMessage = UiSchema.TaggedEnum({ Toggled: {} })

// A provider is an ordinary owner: a headless component with `shares`.
// `Component.define` with no `elements` keeps it host-neutral, so one
// definition works under an HTML root and an OpenTUI one. Its props are
// all optional, so it can be listed alone.
//
// It has no `restore`, so the default applies: its Model is saved with each
// history entry, as the host's is (see "What Back and forward restore").
export const Sidebar = Component.define({
  name: "Sidebar",
  model: Schema.Struct({ collapsed: Schema.Boolean }),
  message: SidebarMessage,
  shares: { value: ({ model }) => model, receives: ["Toggled"] }
}).make({
  init: () => ({ collapsed: false }),
  update: { Toggled: ($) => $.evolve({ collapsed: (collapsed) => !collapsed }) }
})

// Readers don't change: they can't tell a hosted owner from one rendered
// above them. A send re-renders only the components that read `Sidebar`.
export const SidebarToggle = Html.component({
  name: "SidebarToggle",
  model: Schema.Null,
  message: SidebarMessage,
  reads: { sidebar: Sidebar }
}).make({
  init: () => null,
  update: ($, message) => $.send(Sidebar, message),
  view: (h) =>
    h.button
      .attrs({
        "aria-controls": "sidebar",
        "aria-expanded": `${!h.reads.sidebar.collapsed}`
      })
      .on("click", SidebarMessage.Toggled())
      .children("Sidebar")
})

export const SidebarNav = Html.component({
  name: "SidebarNav",
  model: Schema.Null,
  message: Schema.Never,
  reads: { sidebar: Sidebar }
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.nav
      .id("sidebar")
      .attrs({ "aria-label": "Notebooks", hidden: h.reads.sidebar.collapsed ? "" : undefined })
      .children(h.a.attr("href", "/").children("All notes"))
})

// The root has no Sidebar in its view. Its readers sit at any depth, so
// `Shell` requires `Component.Shared<"Sidebar">`. The host can read its
// own providers too, but then each toggle re-renders its whole view.
const Shell = Html.component({
  name: "Shell",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(h.header(SidebarToggle(h, {}), h.h1("Notes")), SidebarNav(h, {}))
})

// List the providers once. The runtime runs the host's `init`, then starts
// each provider in list order, then binds the host's reads and renders. What
// the providers share leaves the host's requirements, so `App` requires
// nothing; take `Sidebar` out of the list and mounting `App` fails to
// type-check. A provider can read the ones listed before it, not after.
// Duplicate names and components without `shares` are type errors.
//
// When the root also provides Layers, put `withProviders` first, so the
// Layer covers what the providers' Commands and Subscriptions require:
// `Shell.pipe(Component.withProviders([Theme, Sidebar]), Component.provide(layer))`.
// At runtime providers use the host's services in either order.
export const App = Shell.pipe(Component.withProviders([Sidebar]))

// A provider can take props from the host. List it with a function of the
// host's props and Model that returns them, the parameters
// `Component.provide`'s `key` takes. A provider with a required prop must be
// listed this way: listed alone it is a type error.
export const Session = Component.define({
  name: "Session",
  props: Schema.Struct({ user: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  shares: ({ props }) => props.user
}).make({ init: () => null, update: ($) => $.model })

export const Greeting = Html.component({
  name: "Greeting",
  model: Schema.Null,
  message: Schema.Never,
  reads: { session: Session }
}).make({ init: () => null, update: ($) => $.model, view: (h) => h.p(`Signed in as ${h.reads.session}`) })

const SignedInShell = Html.component({
  name: "SignedInShell",
  props: Schema.Struct({ user: Schema.String }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(h.header(SidebarToggle(h, {}), Greeting(h, {})), SidebarNav(h, {}))
})

// The function runs at the host's `init`, after each of its updates and
// when its props change. When it returns other props, `Session` keeps its
// Model and only its readers re-render. A function that throws fails the
// host. `withProviders(component, providers)` infers the parameters; in a
// pipe, annotate them: `(props: { readonly user: string }) => ...`.
export const SignedInApp = Component.withProviders(SignedInShell, [
  Sidebar,
  [Session, (props) => ({ user: props.user })]
])

// A provider lives as long as its host, the mount for a root. It isn't dropped
// when its last reader unmounts. A keyed `Component.provide` on the host
// that swaps services restarts it from `init` along with the host's children.
// If it fails, the host fails: the host's parent shows the host's fallback,
// and a root crashes the mount. An owner with the same name rendered lower in
// the tree wins below it, as the nearest owner always does.
//
// The server renders providers and ships their Model in the page state, and
// hydration adopts it. In the message log a provider has its own path,
// `/App/Sidebar[%provider]`, so `Story.fromLog` and devtools treat it like
// any owner, and the host's children keep their paths.
//
// `collects` and `report` work as on any owner, but a hosted owner that
// collects a report from every reader in the app is a performance trap. Keep
// `collects` on owners of one subtree. A provider holds UI state: data from
// the server belongs in a Query.

// In an app: `SidebarToggle.scene.test.ts`. No provider runs in a Scene:
// `shared` gives the reader a value, and `sent` acknowledges its send.
describe("SidebarToggle", () => {
  it.effect("shows the sidebar's state and toggles it", () =>
    Effect.gen(function*() {
      const toggle = HtmlLocator.role("button", { name: "Sidebar" })
      const s = yield* HtmlScene.make(SidebarToggle, {})
      s.shared(Sidebar, { collapsed: true })
        .expect(toggle).toHaveAttribute("aria-expanded", "false")
        .click(toggle)
        .sent(Sidebar, SidebarMessage.Toggled())
    }))
})

// A provider is a headless component, so a Story drives its `update`.
describe("Sidebar", () => {
  it.effect("collapses on Toggled", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(Sidebar, {})
      s.send(SidebarMessage.Toggled())
      assert.isTrue(s.model.collapsed)
    }))
})
