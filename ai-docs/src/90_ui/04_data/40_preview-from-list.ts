/**
 * @title Showing a preview from a list while a detail query loads
 *
 * Pass a summary card from a list click to a detail page through a single
 * `UiAtom.share` slot without seeding the detail query's cache.
 */
import { Note } from "#domain/Note"
import { GetNote } from "#queries/GetNote"
import { ListNotes } from "#queries/ListNotes"
import { Layer, Option, Schema, Struct } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Component, UiAtom, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Notes } from "../fixtures/notes/services/Notes.ts"
import { AppRoute } from "../fixtures/routes.ts"

// A summary card carries only the fields a list already has, never pretending
// to be a full `Note`. Keep this shared slot in its own module so list and
// detail pages can both import it without coupling to each other's queries.
export const NoteCard = Schema.Struct(Struct.pick(Note.fields, ["id", "title"]))
export type NoteCard = typeof NoteCard.Type

// One bounded slot holds the card of the link last clicked. `Atom.keepAlive`
// keeps the value between the list unmounting and the detail page mounting.
export const NotePreview = UiAtom.share(
  Atom.make<Option.Option<NoteCard>>(Option.none()).pipe(Atom.keepAlive),
  {
    name: "NotePreview",
    schema: Schema.Option(NoteCard)
  }
)

export const NotesListMessage = UiSchema.TaggedEnum({
  ClickedNote: { card: NoteCard }
})

// Any list — including parameterized lists and search results — can write the
// card it already holds when its link is clicked.
export const NotesListNoDeps = Html.component({
  name: "NotesList",
  model: Schema.Null,
  message: NotesListMessage,
  queries: { notes: { query: ListNotes, args: () => ({}) } }
}).make({
  init: () => null,
  // The link's click handler runs before the Router follows the link, so the
  // detail page reads the card on its first render, with no skeleton flash.
  update: ($, { card }) => $.run(NotePreview.set(Option.some(card))),
  view: (h) =>
    AsyncResult.match(h.queries.notes, {
      onInitial: () => h.p("Loading notes…"),
      onFailure: () => h.p("The notes couldn't be loaded."),
      onSuccess: ({ value: notes }) =>
        h.ul(
          notes.map((note) =>
            h.li.key(note.id).children(
              h.a.attr("href", AppRoute.Note.href({ params: { id: note.id } }))
                .on("click", NotesListMessage.ClickedNote({ card: { id: note.id, title: note.title } }))
                .children(note.title)
            )
          )
        )
    })
})

// The detail page never imports `ListNotes` or searches the query cache. The
// card never enters `GetNote`'s cache either, so freshness, persistence and
// `GetNote`'s full `Note` type stay untouched.
export const NoteDetailNoDeps = Html.component({
  name: "NoteDetail",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    note: {
      query: GetNote,
      args: ({ props }) => ({ id: props.id }),
      // If `NoteDetail` stays mounted when `props.id` changes, drop the prior
      // note so `onInitial` shows the next card or skeleton instead of stale data.
      dropPrevious: true
    }
  },
  // Requires `AtomRegistry`: provide one shared registry at the app root so
  // list and detail pages read and write the same slot.
  reads: { preview: NotePreview }
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    // Only use the slot when it matches the current note. On a direct visit,
    // or when another note's card is in the slot, there is no heading until
    // the note loads.
    const heading = Option.match(
      Option.filter(h.reads.preview, (card) => card.id === h.props.id),
      { onNone: () => null, onSome: (card) => h.h1(card.title) }
    )

    return AsyncResult.match(h.queries.note, {
      onInitial: () => h.article(heading, h.p("Loading note…")),
      onFailure: () => h.article(heading, h.p.attr("role", "alert").children("Couldn't load this note.")),
      onSuccess: ({ value: note }) =>
        h.article(
          h.h1(note.title),
          h.p(note.body)
        )
    })
  }
})

export const NotesList = NotesListNoDeps.pipe(
  Component.provide(ListNotes.layer.pipe(Layer.provide(Notes.layerHttp)))
)

export const NoteDetail = NoteDetailNoDeps.pipe(
  Component.provide(GetNote.layer.pipe(Layer.provide(Notes.layerHttp)))
)
