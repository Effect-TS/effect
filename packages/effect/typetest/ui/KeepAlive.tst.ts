import { Layer, Schema } from "effect"
import { Component, type MessageLog, Router, UiSchema, type View } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Scene, Story } from "effect/ui/testing"
import { describe, expect, it } from "tstyche"

const NoteId = Schema.String.pipe(Schema.brand("NoteId"))
type NoteId = typeof NoteId.Type

const EditorMessage = UiSchema.TaggedEnum({
  Focus: {},
  Typed: { text: Schema.String }
})
const EditorEvents = UiSchema.TaggedEnum({ Saved: { id: Schema.String } })

const NoteEditor = Html.component({
  name: "NoteEditor",
  props: Schema.Struct({ noteId: Schema.String }),
  model: Schema.String,
  message: EditorMessage,
  events: EditorEvents
}).make({
  init: () => "",
  update: ($, message) => message._tag === "Typed" ? message.text : $.model,
  view: (h, text) => h.textarea.value(text)
})

const ProfileForm = Component.define({
  name: "ProfileForm",
  model: Schema.String,
  message: Schema.Never
})
  .make({
    init: () => "",
    update: ($) => $.model,
    view: (h, text) => h.el("p", text)
  })

const Tooltip = Component.define({
  name: "Tooltip",
  model: Schema.Null,
  message: Schema.Never
})
  .make({ init: () => null, update: ($) => $.model, view: (h) => h.el("span") })

const Message = UiSchema.TaggedEnum({ Saved: { id: Schema.String } })
type Message = typeof Message.Type

const Model = Schema.Struct({
  tab: Schema.Literals(["profile", "notes"]),
  notes: Schema.Record(Schema.String, Schema.Struct({ title: Schema.String })),
  selected: Schema.UndefinedOr(NoteId),
  order: Schema.Array(Schema.String)
})

const AppDef = Html.component({
  name: "App",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Model,
  message: Message
})
type H = Component.Helper<typeof AppDef>

declare const h: H
declare const model: typeof Model.Type
declare const id: string
declare const condition: boolean

describe("keepAlive", () => {
  it("writes keep-alive children inside h.keepAlive, and returns what the content returns", () => {
    expect(h.keepAlive((s) => ProfileForm(s, {}))).type.toBe<
      View.Child<Message, never>
    >()
    expect(
      h.keepAlive((s) =>
        h.div(
          ProfileForm(s, { key: "billing" }),
          ProfileForm(s, { key: "shipping" }),
          NoteEditor(s, { key: "draft", props: { noteId: "a" } }),
          Tooltip(s, {})
        )
      )
    ).type.not.toRaiseError()
    expect(
      h.keepAlive(
        ({ model, key }) => key in model.notes,
        (s) =>
          model.selected !== undefined &&
          NoteEditor(s, {
            key: model.selected,
            props: { noteId: model.selected },
            onEmit: { Saved: (e) => Message.Saved({ id: e.id }) }
          })
      )
    ).type.toBe<false | View.Child<Message, never>>()
    expect(
      h.keepAlive(
        ($) =>
          $.queries !== undefined && $.props.projectId !== "" &&
          $.key in $.model.notes,
        (s) => model.order.map((id) => NoteEditor(s, { key: `note-${id}`, props: { noteId: id } }))
      )
    ).type.not.toRaiseError()
  })

  it("types the predicate from the Model, props and queries of the component that writes the block", () => {
    h.keepAlive(($) => {
      expect($).type.toBe<
        Component.Alive<typeof Model.Type, { readonly projectId: string }, {}>
      >()
      return true
    }, (s) => ProfileForm(s, {}))
    // @ts-expect-error Property 'nope' does not exist
    h.keepAlive(({ model }) => model.nope, (s) => ProfileForm(s, {}))
  })

  it("calls any component with h, whose key isn't checked", () => {
    expect(ProfileForm(h, {})).type.toBe<View.Child<Message, never>>()
    expect(NoteEditor(h, { key: id, props: { noteId: id } })).type.not
      .toRaiseError()
  })

  it("needs a predicate for a key that isn't a literal", () => {
    h.keepAlive((s) =>
      // @ts-expect-error A keep-alive child whose key isn't a literal needs a predicate
      model.order.map((id) => NoteEditor(s, { key: id, props: { noteId: id } }))
    )
    h.keepAlive((s) =>
      // @ts-expect-error A keep-alive child whose key isn't a literal needs a predicate
      NoteEditor(s, { key: model.selected!, props: { noteId: "a" } })
    )
    h.keepAlive((s) =>
      // @ts-expect-error A keep-alive child whose key isn't a literal needs a predicate
      NoteEditor(s, { key: `note-${id}`, props: { noteId: id } })
    )
    const mixed = id as "a" | (string & {})
    // @ts-expect-error A keep-alive child whose key isn't a literal needs a predicate
    h.keepAlive((s) => NoteEditor(s, { key: mixed, props: { noteId: id } }))
    h.keepAlive((s) =>
      NoteEditor(s, {
        // @ts-expect-error A keep-alive child whose key isn't a literal needs a predicate
        key: id as "pinned" | `row-${string}`,
        props: { noteId: id }
      })
    )
    const literal = id as "a" | "b"
    expect(
      h.keepAlive((s) => NoteEditor(s, { key: literal, props: { noteId: id } }))
    ).type.not.toRaiseError()
  })

  it("checks props", () => {
    // @ts-expect-error Argument of type '{}' is not assignable
    h.keepAlive((s) => NoteEditor(s, {}))
  })

  it("types a function that takes s by the block it needs", () => {
    const row = (s: View.KeepAlive<Message, true>, id: string) => NoteEditor(s, { key: id, props: { noteId: id } })
    const one = (s: View.KeepAlive<Message>) => ProfileForm(s, {})
    expect(
      h.keepAlive(({ model, key }) => key in model.notes, (s) => [
        model.order.map((id) => row(s, id)),
        one(s)
      ])
    )
      .type.not.toRaiseError()
    expect(h.keepAlive((s) => one(s))).type.not.toRaiseError()
    // @ts-expect-error Type 'false' is not assignable to type 'true'
    h.keepAlive((s) => row(s, "a"))
    const unchecked = (s: View.KeepAlive<Message>) =>
      // @ts-expect-error A keep-alive child whose key isn't a literal needs a predicate
      NoteEditor(s, { key: id, props: { noteId: id } })
    expect(unchecked).type.toBeCallableWith(
      h as unknown as View.KeepAlive<Message, false>
    )
  })

  it("gives s no keepAlive, so blocks don't nest", () => {
    expect(h).type.toHaveProperty("keepAlive")
    h.keepAlive((s) => expect(s).type.not.toHaveProperty("keepAlive"))
  })

  it("calls a union of components", () => {
    const either = condition ? ProfileForm : Tooltip
    expect(h.keepAlive((s) => either(s, {}))).type.toBe<
      View.Child<Message, never>
    >()
  })

  it("calls a headless component with s as with h", () => {
    const Headless = Component.define({
      name: "Headless",
      model: Schema.Null,
      message: Schema.Never
    }).make({ init: () => null, update: ($) => $.model, parts: () => ({}) })
    expect(h.keepAlive((s) => Headless(s, { view: () => s.el("p") }))).type.not
      .toRaiseError()
  })
})

const Upload = Html.component({
  name: "Upload",
  keepAlive: true,
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.String,
  message: Schema.Never
}).make({ init: () => "", update: ($) => $.model, view: (h) => h.p() })

describe("keepAlive: true", () => {
  it("is called with s, never with h", () => {
    expect(h.keepAlive((s) => Upload(s, { props: { id: "a" } }))).type.toBe<
      View.Child<Message, never>
    >()
    const row = (s: View.KeepAlive<Message>) => Upload(s, { props: { id } })
    expect(h.keepAlive((s) => row(s))).type.not.toRaiseError()
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Upload(h, { props: { id: "a" } })
    const either = condition ? Upload : Tooltip
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    either(h, { props: { id: "a" } })
    // @ts-expect-error Argument of type
    Upload<Message, never, never, true>(h, { props: { id: "a" } })
  })

  it("is required when it may be true", () => {
    const options = {
      name: "Widened",
      keepAlive: true,
      model: Schema.Null,
      message: Schema.Never
    }
    const Widened = Html.component(options).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.p()
    })
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Widened(h, {})
    const Either = Component.lazy(
      "Either",
      async () => condition ? Upload : Component.provide(Upload, Layer.empty)
    )
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Either(h, { props: { id } })
    const Mixed = Component.lazy(
      "Mixed",
      async () => condition ? Upload : Tooltip
    )
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Mixed(h, { props: { id } })
  })

  it("is kept by Html.component(logic), lazy and provide", () => {
    const logic = Component.define({
      name: "UploadLogic",
      keepAlive: true,
      model: Schema.String,
      message: Schema.Never
    }).logic({ init: () => "", update: ($) => $.model })
    const Hosted = Html.component(logic).make({ view: (h) => h.p() })
    const Lazy = Component.lazy("Upload", () => Promise.resolve(Upload))
    const Provided = Component.provide(Upload, Layer.empty)
    const Piped = Upload.pipe(Component.provide(Layer.empty))
    expect(
      h.keepAlive((s) => [
        Hosted(s, {}),
        Lazy(s, { key: "lazy", props: { id } }),
        Provided(s, { key: "provided", props: { id } }),
        Piped(s, { key: "piped", props: { id } })
      ])
    ).type.not.toRaiseError()
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Hosted(h, {})
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Lazy(h, { props: { id } })
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Provided(h, { props: { id } })
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Piped(h, { props: { id } })
  })

  it("can't be set on a headless component", () => {
    const Headless = Component.define({
      name: "Headless",
      keepAlive: true,
      model: Schema.Null,
      message: Schema.Never
    })
    Headless.make({
      init: () => null,
      update: ($) => $.model,
      // @ts-expect-error No overload matches this call
      parts: () => ({})
    })
    const Owner = Component.define({
      name: "Owner",
      keepAlive: true,
      model: Schema.Null,
      message: Schema.Never,
      shares: { value: () => 1, schema: Schema.Number }
    })
    // @ts-expect-error No overload matches this call
    Owner.make({ init: () => null, update: ($) => $.model })
  })

  it("isn't callable with h once erased", () => {
    const u: unknown = Upload
    if (Component.isComponent(u)) {
      expect(u).type.not.toBeCallableWith(h, { props: { id } })
      expect(h.keepAlive((s) => u(s, { props: { id } }))).type.not
        .toRaiseError()
    }
  })

  it("isn't callable with h from a child, a log entry or a story", () => {
    const child = h.keepAlive((s) => Upload(s, { props: { id } }))
    if (Component.TypeId in child.component) {
      // @ts-expect-error This expression is not callable
      child.component(h, { props: { id } })
    }
    const entry = {} as MessageLog.Entry
    if (entry._tag === "Mounted") {
      // @ts-expect-error This expression is not callable
      entry.component(h, { props: entry.props })
    }
    const story = Story.start(Upload, { id }).current
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    story.component(h, { props: { id } })
    expect(h.keepAlive((s) => story.component(s, { props: { id } }))).type.not.toRaiseError()
    expect(Story.head(story)).type.not.toRaiseError()
  })

  it("types its own view helpers and head", () => {
    const UploadDef = Html.component({
      name: "Upload",
      keepAlive: true,
      model: Schema.Null,
      message: Schema.Never
    })
    const row = (h: Component.Helper<typeof UploadDef>) => h.p()
    const Defined = UploadDef.make({ init: () => null, update: ($) => $.model, view: (h) => row(h) })
    expect(Story.head).type.toBeCallableWith(Defined, null)
  })

  it("mounts as a root, and is named by a page and a scene", () => {
    expect(BrowserHost.mount).type.toBeCallableWith(
      Upload,
      { id },
      {} as Element
    )
    expect(Story.make).type.toBeCallableWith(Upload, { id })
    const page = Router.page(Upload, { id })
    // @ts-expect-error This expression is not callable
    page.component(h, { props: { id } })
    const Loaded = Component.lazy("Loaded", async () => page.component)
    const Provided = Component.provide(page.component, Layer.empty)
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Loaded(h, { props: { id } })
    // @ts-expect-error This component is defined with keepAlive: true, so write it inside h.keepAlive
    Provided(h, { props: { id } })
    expect(Scene.children).type.toBeCallableWith(
      {} as View.Node<Message>,
      Upload
    )
  })
})
