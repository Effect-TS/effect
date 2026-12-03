/**
 * @title Resetting a draft when its value changes
 *
 * Keep a draft beside the value it follows, and reset it with `onPropsChange`
 * when a new value arrives in props.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

// New props re-render a child and keep its Model. `onPropsChange` turns
// them into a message: it gets the new props and the previous ones, and
// returns a message, or `undefined` to send none. Its `update` sees the new
// `$.props` with the Model they found, and the first view after the change
// shows the Model that `update` returns, so the input never shows a stale
// draft. Mounting sends nothing: `init` reads the first props.
//
// Other ways to follow a prop:
//
// - Start a fresh instance: re-key the child on the value. The child loses
//   the rest of its Model, and its nodes and focus.
// - Restart work and keep the Model: key a Subscription on the prop with
//   `Subscription.make(name, deps, build)`.

const NoteFilterMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { text: Schema.String },
  SubmittedDraft: {},
  ChangedFilter: { filter: Schema.String }
})

export const NoteFilterEvents = UiSchema.TaggedEnum({
  Applied: { filter: Schema.String }
})

// The parent owns the applied filter, which a preset, a saved search or the
// URL can change. The child owns only the text being typed.
export const NoteFilter = Html.component({
  name: "NoteFilter",
  props: Schema.Struct({
    filter: Schema.String,
    matches: Schema.Number
  }),
  model: Schema.Struct({ draft: Schema.String }),
  message: NoteFilterMessage,
  events: NoteFilterEvents,
  // Compare only the prop the draft follows: a new match count keeps what
  // the user is typing.
  onPropsChange: (props, previous) =>
    props.filter === previous.filter
      ? undefined
      : NoteFilterMessage.ChangedFilter({ filter: props.filter })
}).make({
  init: ($) => ({ draft: $.props.filter }),
  update: ($, message) =>
    NoteFilterMessage.match(message, {
      UpdatedDraft: ({ text }) => ({ draft: text }),
      // The parent applies the filter, and the new props reset the draft to
      // the text it already holds.
      SubmittedDraft: () => $.set($.model).emit(NoteFilterEvents.Applied({ filter: $.model.draft })),
      // The input keeps its node and focus.
      ChangedFilter: ({ filter }) => ({ draft: filter })
    }),
  view: (h, model) =>
    h.div.class("note-filter").children(
      h.form.on("submit", NoteFilterMessage.SubmittedDraft()).children(
        h.input
          .attr("aria-label", "Filter notes")
          .value(model.draft)
          .on("input", ({ value }) => NoteFilterMessage.UpdatedDraft({ text: value })),
        h.button.attr("type", "submit").children("Apply")
      ),
      h.span(`${h.props.matches} matches`)
    )
})

const NotesMessage = UiSchema.TaggedEnum({
  ClickedPreset: { filter: Schema.String },
  AppliedFilter: { filter: Schema.String }
})

const presets = ["#todo", "#meeting", "#idea"]

// A preset changes the filter here, and `NoteFilter` follows it.
export const Notes = Html.component({
  name: "Notes",
  props: Schema.Struct({ notes: Schema.Array(Schema.String) }),
  model: Schema.Struct({ filter: Schema.String }),
  message: NotesMessage
}).make({
  init: () => ({ filter: "" }),
  update: (_, message) => ({ filter: message.filter }),
  view: (h, model) =>
    h.div(
      presets.map((preset) =>
        h.button.key(preset)
          .attrs({ type: "button", "aria-pressed": `${model.filter === preset}` })
          .on("click", NotesMessage.ClickedPreset({ filter: preset }))
          .children(preset)
      ),
      NoteFilter(h, {
        props: {
          filter: model.filter,
          matches: h.props.notes.filter((note) => note.includes(model.filter)).length
        },
        onEmit: {
          Applied: ({ filter }) => NotesMessage.AppliedFilter({ filter })
        }
      })
    )
})
