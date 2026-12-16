import { describe, it } from "@effect/vitest"
import { Layer, Schema } from "effect"
import { Assert } from "effect/testing"
import { Component, Feature, UiSchema, View } from "effect/ui"

const RowMessage = UiSchema.TaggedEnum({ Typed: { text: Schema.String } })
const RowEvents = UiSchema.TaggedEnum({ Changed: { text: Schema.String } })

const RowDef = Component.define({
  name: "Row",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.String,
  message: RowMessage,
  events: RowEvents
})

const Row = RowDef.make({
  init: () => "",
  update: ($) => $.model,
  view: (h, text) => h.el("li", text)
})

const ListboxDef = Component.define({
  name: "Listbox",
  model: Schema.Null,
  message: Schema.Never
})

const Listbox = ListboxDef.make({
  init: () => null,
  update: ($) => $.model,
  parts: (p) => ({ id: p.id("list") })
})

class Todos extends Feature.Service<Todos>()("Todos", {
  props: Schema.Struct({}),
  events: RowEvents
}) {}

const ParentMessage = UiSchema.TaggedEnum({ Changed: { text: Schema.String } })
const h = View.makeHelper<typeof ParentMessage.Type, {}>({}, undefined)

describe("a component call", () => {
  it("is a function that keeps the component's fields", () => {
    Assert.strictEquals(typeof Row, "function")
    Assert.strictEquals(Row.definition, RowDef)
    Assert.strictEquals(Row.definition.name, "Row")
    // The function's own name isn't the component's.
    Assert.notStrictEquals(Row.name, "Row")
    Assert.isTrue(Component.isComponent(Row))
    Assert.isFalse(Component.isHeadless(Row))
    Assert.strictEquals(Row.pipe((c) => c.definition.name), "Row")
    // `call`, `apply` and `bind` are Function.prototype's.
    Assert.strictEquals(Row.call, Function.prototype.call)
    Assert.strictEquals(Row.apply, Function.prototype.apply)
    Assert.strictEquals(Row.bind, Function.prototype.bind)
  })

  it("keeps its fields enumerable, so a copy keeps them", () => {
    const copy = { ...Row }
    Assert.strictEquals(copy.definition, RowDef)
    Assert.strictEquals(copy.update, Row.update)
    Assert.containsAll(Object.keys(Row), [
      "definition",
      "props",
      "model",
      "message",
      "init",
      "update",
      "view"
    ])
    Assert.containsAll(Object.keys(Listbox), ["definition", "parts"])
  })

  it("builds a child with a key", () => {
    const onEmit = (events: typeof RowEvents.Type) => ParentMessage.Changed({ text: events.text })
    const child = Row(h, { key: "a", props: { id: "a" }, onEmit })
    Assert.strictEquals(child._tag, "Child")
    Assert.strictEquals(child.component, Row)
    Assert.strictEquals(child.key, "a")
    Assert.equals(child.props, { id: "a" })
    Assert.strictEquals(child.onEmit, onEmit)
    Assert.isUndefined(child.fallback)
    Assert.isUndefined(child.onFailure)
    Assert.isUndefined(child.view)
  })

  it("defaults props and onEmit, and has the empty key without one", () => {
    const child = Listbox(h, { key: "Menu", view: () => h.el("ul") })
    Assert.strictEquals(child.key, "Menu")
    Assert.equals(child.props, {})
    Assert.isUndefined(child.onEmit({}))
    Assert.strictEquals(Row(h, { props: { id: "a" } }).key, "")
  })

  it("keeps a headless component's view", () => {
    const view = () => h.el("ul")
    const child = Listbox(h, { key: "l", view })
    Assert.isTrue(Component.isHeadless(Listbox))
    Assert.strictEquals(typeof Listbox, "function")
    Assert.strictEquals(Listbox.definition, ListboxDef)
    Assert.strictEquals(Listbox.definition.name, "Listbox")
    Assert.strictEquals(child.component, Listbox as unknown)
    Assert.strictEquals(child.view, view)
  })

  it("works on a provided component, which is a new callable component", () => {
    const Provided = Component.provide(Row, Layer.empty)
    Assert.notStrictEquals<unknown>(Provided, Row)
    Assert.strictEquals(typeof Provided, "function")
    // `provide` keeps the definition, so nested provides do too.
    Assert.strictEquals(Provided.definition, RowDef)
    Assert.strictEquals(
      Component.provide(Provided, Layer.empty).definition,
      RowDef
    )
    Assert.containsAll(Object.keys(Provided), [
      "definition",
      "layer",
      "update"
    ])
    Assert.isTrue(Component.isComponent(Provided))
    Assert.defined(Provided.layer)
    Assert.strictEquals(Provided.update, Row.update)
    Assert.strictEquals(
      Provided(h, { key: "p", props: { id: "p" } }).component,
      Provided
    )
  })
})

describe("a feature's render", () => {
  it("builds a child for the service", () => {
    const fallback = () => h.el("p", "loading")
    const child = Todos.render(h, { key: "t", fallback })
    Assert.strictEquals(child.component, Todos)
    Assert.strictEquals(child.key, "t")
    Assert.strictEquals(child.fallback, fallback)
    Assert.strictEquals(Todos.render(h, { fallback }).key, "")
    // Detached, it still builds a child for the feature.
    const render = Todos.render
    Assert.strictEquals(render(h, { key: "d", fallback }).key, "d")
  })
})
