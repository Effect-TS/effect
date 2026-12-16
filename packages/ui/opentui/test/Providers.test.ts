import { OpenTui } from "@effect/ui-opentui"
import { OpenTuiTest } from "@effect/ui-opentui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { Component, UiSchema } from "effect/ui"

const AppMessage = UiSchema.TaggedEnum({ Switched: {} })

// Defined with `Component.define` and no `elements`: one definition for every host.
const Session = Component.define({
  name: "Session",
  props: Schema.Struct({ user: Schema.String, tenant: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  shares: ({ props }) => `${props.tenant}/${props.user}`
}).make({ init: () => null, update: ($) => $.model })

const Reader = OpenTui.component({
  name: "Reader",
  model: Schema.Null,
  message: Schema.Never,
  reads: { session: Session }
}).make({ init: () => null, update: ($) => $.model, view: (h) => h.text(`session:${h.reads.session}`) })

const Shell = OpenTui.component({
  name: "Shell",
  props: Schema.Struct({ user: Schema.String }),
  model: Schema.String,
  message: AppMessage
}).make({ init: () => "acme", update: () => "globex", view: (h) => h.box(Reader(h, {})) })

describe("Component.provide with providers", () => {
  it.effect("a provider takes props from an OpenTUI host's props and Model", () =>
    Effect.gen(function*() {
      const App = Component.provide(Shell, [{
        provider: Session,
        props: (props, model) => ({ user: props.user, tenant: model })
      }])
      const app = yield* OpenTuiTest.mount(App, { user: "u1" }, { width: 30, height: 4 })
      Assert.includes(app.captureFrame(), "session:acme/u1")
      app.root.send(AppMessage.Switched())
      yield* app.settle
      Assert.includes(app.captureFrame(), "session:globex/u1")
    }))
})
