/**
 * @title App-wide state with Component.provide
 *
 * Share app-wide state by hosting providers on the root with
 * `Component.provide`. Readers use `reads` and `$.send` as usual.
 */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Story } from "effect/ui/testing"

export const SidebarMessage = UiSchema.TaggedEnum({ Toggled: {} })

// A hosted provider is defined like any other: a headless component with
// `shares`. `Component.define` with no `elements` keeps it host-neutral, so
// one definition works under an HTML root and an OpenTUI one. Its props are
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

// Readers use the same API for hosted providers and providers rendered above
// them. Toggling the sidebar changes its shared value and re-renders its readers.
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

// Providers start after the host's `init`, in list order, before the host
// binds its reads. A provider can read the ones listed before it.
// Hosting Sidebar satisfies Shell's shared-state requirement; without it, the
// mount of Shell fails to type-check where it is run.
// Duplicate names and components without `shares` are type errors.
//
// Layers can appear anywhere in the list and supply services to all its providers.
// Layers in the list cannot use each other's services. For example:
// `Component.provide(Shell, [Sidebar, layer])`.
export const App = Shell.pipe(Component.provide([Sidebar]))

// Supply required or derived props with { provider, props: (props, model) => providerProps }.
// The function receives the host's props and Model. Session requires a user,
// so listing Session alone is a type error.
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
// when its props change. `Session` keeps its Model when its props change;
// a new user changes its shared value and re-renders its readers.
// A function that throws fails the host.
// `provide(component, list)` infers the parameters; in a pipe, annotate
// them: `(props: { readonly user: string }) => ...`.
export const SignedInApp = Component.provide(SignedInShell, [
  Sidebar,
  { provider: Session, props: (props) => ({ user: props.user }) }
])

// A hosted provider lives as long as its host, the mount for a root. It isn't
// dropped when its last reader unmounts. A keyed `Component.provide` on the
// host that swaps services restarts it from `init` along with the host's
// children. If it fails, the host fails: the host's parent shows the host's
// fallback, and a root crashes the mount. A provider with the same name
// rendered lower in the tree wins below it, as the nearest provider always
// does.
//
// The server renders hosted providers and ships their Model in the page
// state, and hydration adopts it. In the message log a hosted provider has its own path,
// `/Shell/Sidebar[%provider]`, so `Story.fromLog` and devtools treat it like
// any provider, and the host's children keep their paths.
//
// `collects` and `report` work as on any provider, but a hosted provider that
// collects reports from every reader aggregates them across the app. Keep
// `collects` on providers of one subtree to limit that work. Use a Query for
// data from the server.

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
