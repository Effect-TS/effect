import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  ClearFeedback,
  CopySectionLink,
  Permalink,
  PermalinkMessage
} from "./Permalink.ts"

describe("Permalink", () => {
  it.effect("copies the clicked heading's fragment", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(Permalink, {
        id: "play-tests",
        label: "Play tests"
      })
      scene.click(
        HtmlLocator.role("button", {
          name: "Copy link to Play tests"
        })
      )
        .expectExact(CopySectionLink.make({ id: "play-tests" }))
        .resolve(
          CopySectionLink,
          PermalinkMessage.FinishedCopy({ copied: true })
        )
        .expect(HtmlLocator.role("status")).toExist()
        .resolve(ClearFeedback, PermalinkMessage.Cleared())
    }))
})
