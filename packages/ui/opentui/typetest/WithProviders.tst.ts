// SPIKE for EFF-5162.
import { OpenTui, OpenTuiHost } from "@effect/ui-opentui"
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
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

const Reader = OpenTui.component({
  name: "Reader",
  model: Schema.Null,
  message: SidebarMessage,
  reads: { sidebar: Sidebar, theme: Theme }
}).make({
  init: () => null,
  update: ($, message) => $.send(Sidebar, message),
  view: (h) => h.text(h.reads.theme + String(h.reads.sidebar.collapsed))
})

const Shell = OpenTui.component({
  name: "Shell",
  model: Schema.Null,
  message: Schema.Never,
  reads: { sidebar: Sidebar }
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.text(Reader(h, {}))
})

describe("Component.withProviders under an OpenTUI root", () => {
  it("hosts providers defined with Component.define", () => {
    const App = Shell.pipe(Component.withProviders([Sidebar, Theme]))
    expect<Component.Requirements<typeof App>>().type.toBe<never>()
    expect(OpenTuiHost.mount).type.toBeCallableWith(App, {})
  })
})
