// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Locator, TestHost } from "effect/ui/testing"

const provideHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()))
const click = (root: { readonly get: (locator: Locator.Locator) => unknown }, text: string) =>
  Locator.fire(root.get(Locator.text(text, { exact: true })) as never, "click")

const SessionMessage = UiSchema.TaggedEnum({ Renamed: { name: Schema.String } })
const AppMessage = UiSchema.TaggedEnum({ Switched: {} })

const make = () => {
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
    view: (h) => {
      renders.app++
      return h.main(h.button.on("click", AppMessage.Switched()).children("switch"), Reader(h, {}))
    }
  })
  return { Session, Reader, Shell, events, renders }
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
})
