import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { Story } from "effect/ui/testing"
import { App, AppMessage } from "./App.ts"

it.effect("updates the name in the greeting", () =>
  Effect.gen(function*() {
    const story = yield* Story.make(App, {})
    story.send(AppMessage.ChangedName({ name: "Ada" }))
    assert.strictEqual(story.model.name, "Ada")
  }))
