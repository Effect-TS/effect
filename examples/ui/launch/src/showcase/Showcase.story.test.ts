import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { Story } from "effect/ui/testing"
import {
  FinishHoverPlay,
  playingAt,
  Showcase,
  ShowcaseMessage
} from "./Showcase.ts"

describe("Showcase", () => {
  it.effect("plays a hovered tile once, for as long as a timed one", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Showcase, {})
      story.send(ShowcaseMessage.EnteredTile({ name: "Switch" }))
        .expectExact(FinishHoverPlay)
      Assert.equals(story.model.hovered, ["Switch"])
      story.resolve(
        FinishHoverPlay,
        ShowcaseMessage.FinishedHoverPlay({ name: "Switch" })
      )
      Assert.equals(story.model.hovered, [])
    }))

  it.effect("ignores the pointer on a tile that is already playing", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Showcase, {})
      // At step 0 the timer plays the first tile.
      const [first] = playingAt(0)
      story.given({ step: 0, hovered: [] })
        .send(ShowcaseMessage.EnteredTile({ name: first! }))
      Assert.equals(story.model.hovered, [])
    }))
})
