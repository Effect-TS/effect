import { Schema } from "effect"
import { Query } from "effect/ui"

export const Note = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String
})
export type Note = typeof Note.Type

// How search results are ordered, by title.
export const NoteSort = Schema.Literals(["asc", "desc"])
export type NoteSort = typeof NoteSort.Type

// What a search asks for. `page` starts at 1.
export interface NoteSearch {
  readonly q: string
  readonly page: number
  readonly sort: NoteSort
}

// One page of search results, and how many pages there are.
export const NoteResults = Schema.Struct({
  notes: Schema.Array(Note),
  pages: Schema.Number
})
export type NoteResults = typeof NoteResults.Type

export class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", {
  id: Schema.String
}) {}

// The note exists, or may, but couldn't be loaded: the server failed, the
// network dropped, or the response didn't decode. A retry can fix this, so a
// view must never show it as a missing note.
export class NoteLoadError extends Schema.TaggedError<NoteLoadError>()("NoteLoadError", {
  id: Schema.String,
  reason: Schema.String
}) {}

export class NoteSaveError extends Schema.TaggedError<NoteSaveError>()("NoteSaveError", {
  reason: Schema.String
}) {}

// The invalidation tag of every notes query. A Command that changes a note
// invalidates it: watched entries refetch at once, idle ones when next used.
export const NotesTag = Query.Tag("notes")
