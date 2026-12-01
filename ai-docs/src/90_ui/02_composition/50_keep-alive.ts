/**
 * @title Keeping children alive with h.keepAlive
 *
 * Preserve each tab's draft while hidden, and unmount its editor when the
 * tab closes.
 */
import { Note } from "#domain/Note"
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { NoteEditor } from "../fixtures/notes/components/NoteEditor.ts"

// When a view stops declaring a child, the child unmounts: it loses its Model
// and its running Commands are interrupted. Call the child with the `s` from
// `h.keepAlive` to preserve its Model and keep its Commands and Subscriptions
// running while hidden. Gate a Subscription on the Model if it should pause.
//
// To require this at child call sites, set `keepAlive: true` in
// `Component.define` (or a host helper such as `Html.component`). Calling that
// component with plain `h` becomes a type error. The option checks call sites;
// calling with `s` provides the runtime retention. Root mounting is still
// allowed, and `Component.lazy` and `Component.provide` preserve the check.
// Headless components cannot set the option.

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
    // A record lets the keep-alive predicate check each key without scanning
    // the open tabs.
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
    // Removing the key makes the keep-alive predicate unmount that editor.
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
      // A predicate allows keys from data and runs for every kept child on
      // each render. Read its current model, props or queries rather than
      // capturing the view's model, which can be stale while a child is hidden.
      // A predicate that reads none of these fails the component.
      h.keepAlive(
        ({ key, model }) => key in model.open,
        (s) => {
          const note = model.active === null ? undefined : model.open[model.active]
          return note && NoteEditor(s, { key: note.id, props: { note } })
        }
      ),
      // Without a predicate, the scratchpad lives as long as NoteTabs and
      // keeps its draft while another tab is active. Its key must be a literal
      // or omitted.
      h.keepAlive((s) =>
        model.active === null &&
        NoteEditor(s, { key: "scratchpad", props: { note: scratchpad } })
      )
    )
})

// Pitfalls:
// - Call ordinary children with `h` if they should unmount when hidden.
//   Headless components and feature `render` functions accept `s` but aren't kept.
// - A kept child keeps the props and `onEmit` of the last render that placed
//   it. When it needs fresh props while hidden, render it inside a `hidden`
//   element instead.
// - A view helper typed `View.Helper` drops the mark `s` carries, so a child
//   it renders with that `s` is kept, but its key isn't checked.
// - Type a helper that calls a `keepAlive: true` component with
//   `View.KeepAlive<Msg>`. Use `Component.Mountable.Any` to inspect components
//   regardless of the flag; it exposes their members without a call signature.
