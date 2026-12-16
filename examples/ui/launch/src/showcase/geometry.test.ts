import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { floating, keyboardCover, stage } from "./geometry.ts"

describe("kit geometry", () => {
  it("places the box below the anchor at rest, and flips it above when playing", () => {
    const rest = floating(false)
    Assert.strictEquals(rest.side, "bottom")
    Assert.greaterThan(rest.box.y, rest.anchor.y + rest.anchor.height)

    const playing = floating(true)
    Assert.strictEquals(playing.side, "top")
    Assert.lessThan(
      playing.box.y + playing.box.height,
      playing.anchor.y
    )
  })

  it("keeps the box inside the stage", () => {
    for (const on of [false, true]) {
      const { box } = floating(on)
      Assert.greaterThanOrEqualTo(box.x, 0)
      Assert.greaterThanOrEqualTo(box.y, 0)
      Assert.lessThanOrEqualTo(box.x + box.width, stage.width)
      Assert.lessThanOrEqualTo(box.y + box.height, stage.height)
    }
  })

  it("shows no keyboard at rest, and part of the screen covered when playing", () => {
    Assert.strictEquals(keyboardCover(false), 0)
    const cover = keyboardCover(true)
    Assert.greaterThan(cover, 0.2)
    Assert.lessThan(cover, 0.6)
  })
})
