/**
 * @title Testing update with a Story
 *
 * Drive `update` with messages and resolve Commands by hand, with no runtime
 * or view.
 */
import type { Note } from "#domain/Note"
import { NoteEditor, NoteEditorEvents, NoteEditorMessage, SaveNote } from "#notes/components/NoteEditor"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Story } from "effect/ui/testing"

// In an app this file sits next to the component:
// `notes/components/NoteEditor.story.test.ts`. Test logic with a Story: what
// a message does to the Model and which Commands it runs. Test what the user
// sees with a Scene.
const note: Note = { id: "n1", title: "Shopping", body: "Milk" }
const edited: Note = { ...note, body: "Oat milk" }

describe("NoteEditor", () => {
  it.effect("saves the draft and tells its parent", () =>
    Effect.gen(function*() {
      // `make` is scoped, and `it.effect` provides the scope. When the test
      // ends, the scope closes and an end check fails on any Command still
      // pending or any event not acknowledged. It is skipped when the test
      // already failed, so a failure reports only itself.
      const story = yield* Story.make(NoteEditor, { note })

      // Each step runs when called, throws on failure and returns the
      // cursor, so steps chain. Read the Model from the cursor between them.
      story.send(NoteEditorMessage.UpdatedBody({ body: edited.body }))
      assert.strictEqual(story.model.draft, edited.body)

      // Nothing runs in a Story, so a Subscription is asserted by its key.
      assert.deepStrictEqual(story.subscriptions, ["autosave:1"])

      // A Command stays pending as data until a step resolves it. A
      // definition matches any args, and `pending` holds what was issued.
      story.send(NoteEditorMessage.RequestedSave()).expectExact(SaveNote)
      assert.deepStrictEqual(story.pending[0].command.args, { note: edited })

      // `SaveNote`'s body returns a `NoteEditorMessage`, so `resolve` takes
      // that message. A Command mapped with `Command.map` or `Command.match`
      // takes its own result instead, or its typed error in `fail`, and the
      // mapping runs in the test.
      story.resolve(SaveNote, NoteEditorMessage.SucceededSaveNote({ note: edited }))
      assert.strictEqual(story.model.saved, edited.body)

      // An emitted event is acknowledged by naming it.
      story.emitted(NoteEditorEvents.Saved({ note: edited }))
    }))

  it.effect("starts from any Model with given", () =>
    Effect.gen(function*() {
      // `given` skips the messages it would take to reach a state. Called
      // first, it replaces what `init` produced. A component with queries
      // passes their results too: `story.given(model, { note })`.
      const story = yield* Story.make(NoteEditor, { note })
      story.given((model) => ({ ...model, draft: edited.body, error: "Offline" }))
        .send(NoteEditorMessage.RequestedSave())
        .expectExact(SaveNote)
      // A retry clears the last error while the save runs.
      assert.isNull(story.model.error)
      story.resolve(SaveNote, NoteEditorMessage.FailedSaveNote({ reason: "Offline" }))
      assert.strictEqual(story.model.error, "Offline")
    }))

  it("refuses to move on past an unacknowledged event", () => {
    // `start` gives the same cursor with no end check, so a test can assert
    // that a step throws. Every acting step throws while an earlier event,
    // send or blocking Command is unaccounted for.
    const story = Story.start(NoteEditor, { note })
      .send(NoteEditorMessage.UpdatedBody({ body: edited.body }))
      .send(NoteEditorMessage.RequestedSave())
      .resolve(SaveNote, NoteEditorMessage.SucceededSaveNote({ note: edited }))
    assert.throws(() => story.send(NoteEditorMessage.UpdatedBody({ body: "" })))
  })
})
