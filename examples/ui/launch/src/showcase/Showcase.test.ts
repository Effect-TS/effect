import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { modules, playingAt } from "./Showcase.ts"

describe("kit wall", () => {
  it("plays no more than three tiles at a time", () => {
    for (let step = -1; step < modules.length * 2; step++) {
      const playing = playingAt(step)
      Assert.lessThanOrEqualTo(playing.length, 3)
      Assert.strictEquals(new Set(playing).size, playing.length)
    }
  })

  it("starts every tile once in each round", () => {
    const started = Array.from(
      { length: modules.length },
      (_, step) => playingAt(step)[0]
    )
    Assert.equals([...started].sort(), [...modules].sort())
  })
})
