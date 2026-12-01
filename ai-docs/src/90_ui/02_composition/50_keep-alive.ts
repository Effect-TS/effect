/**
 * @title Keeping children alive with h.keepAlive
 *
 * Keep hidden tabs' state with `h.keepAlive`, and end closed ones with a
 * predicate.
 */
import { Note } from "#domain/Note"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { NoteEditor } from "../fixtures/notes/components/NoteEditor.ts"

// A child the view stops writing unmounts and loses its Model. Write it with
// the `s` of `h.keepAlive` instead of `h` and it is kept while hidden: its
// Model, its Commands in flight and its Subscriptions carry on (gate a
// Subscription on the Model if it should pause). Keeping is chosen at the
// call, so `NoteEditor` itself doesn't change.
//
// A component whose state must not be lost to an unmount, such as a dialog
// with an upload in flight, can require its callers to keep it: define it
// with `keepAlive: true`, and calling it with `h` is a type error that says
// to write it inside `h.keepAlive`. The option only checks call sites: the
// child is kept because it's called with `s`. It still mounts as the root,
// `Component.lazy` and `Component.provide` keep the check, and a headless
// component can't set it.

const scratchpad: Note = { id: "scratchpad", title: "Scratchpad", body: "" }

export const NoteTabsMessage = UiSchema.TaggedEnum({
  ClickedTab: { id: Schema.String },
  ClickedClose: { id: Schema.String },
  ClickedScratchpad: {}
})

export const NoteTabs = Html.component({
  name: "NoteTabs",
  props: Schema.Struct({ notes: Schema.Array(Note) }),
  model: Schema.Struct({
    // Open tabs as a record: the predicate below looks a key up on every
    // render for every kept child, so keep that lookup O(1). Scanning an
    // array there makes each render quadratic.
    open: Schema.Record(Schema.String, Note),
    active: Schema.NullOr(Schema.String)
  }),
  message: NoteTabsMessage
}).make({
  init: ($) => ({
    open: Object.fromEntries($.props.notes.map((note) => [note.id, note])),
    active: $.props.notes[0]?.id ?? null
  }),
  update: {
    ClickedTab: ($, { id }) => $.evolve({ active: id }),
    ClickedScratchpad: ($) => $.evolve({ active: null }),
    // Removing the key makes the predicate false, which ends that editor.
    // There is no call that ends a kept child. To start one over, change its
    // key and let the predicate reject the old one.
    ClickedClose: ($, { id }) =>
      $.evolve({
        open: ({ [id]: _closed, ...rest }) => rest,
        active: (active) => active === id ? null : active
      })
  },
  view: (h, model) =>
    h.div(
      h.nav(
        Object.values(model.open).map((note) =>
          h.span.key(note.id).children(
            h.button.on("click", NoteTabsMessage.ClickedTab({ id: note.id })).children(note.title),
            h.button.on("click", NoteTabsMessage.ClickedClose({ id: note.id })).children("×")
          )
        ),
        h.button.on("click", NoteTabsMessage.ClickedScratchpad()).children("Scratchpad")
      ),
      // With a predicate, keys may come from data. The runtime asks it about
      // each live child on every render, whether or not this render wrote the
      // child, so it reads `model` from its argument. The view's `model` is
      // stale on renders that don't write the child, and a predicate that
      // reads none of `model`, `props` or `queries` fails the component.
      h.keepAlive(
        ({ key, model }) => key in model.open,
        (s) => {
          const note = model.active === null ? undefined : model.open[model.active]
          return note && NoteEditor(s, { key: note.id, props: { note } })
        }
      ),
      // Without a predicate a kept child lives as long as this component,
      // and its key must be a literal (or left out). Children with different
      // lifetimes go in different blocks. The scratchpad keeps its draft while a
      // note tab is active.
      h.keepAlive((s) =>
        model.active === null &&
        NoteEditor(s, { key: "scratchpad", props: { note: scratchpad } })
      )
    )
})

// Pitfalls:
// - Every component called with `s` is kept. Pass `h` for anything in the
//   block that should unmount as usual. A headless component or a feature's
//   `render` takes `s` but isn't kept.
// - A kept child keeps the props and `onEmit` of the last render that placed
//   it. When it needs fresh props while hidden, render it inside a `hidden`
//   element instead.
// - A view helper typed `View.Helper` drops the mark `s` carries, so a child
//   it renders with that `s` is kept, but its key isn't checked.
// - A view helper that calls a `keepAlive: true` component takes
//   `View.KeepAlive<Msg>`, not `View.Helper`. Such a component isn't a
//   `Component.Any`, which is callable with `h`.
