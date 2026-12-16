import { it } from "@effect/vitest"
import { Assert } from "effect/testing"
import { DirectionProvider } from "effect/ui/kit"
import { Story } from "effect/ui/testing"

it("DirectionProvider gives the direction it was told, left to right by default", () => {
  Assert.strictEquals(
    Story.parts(DirectionProvider, { model: {}, props: {} }).direction,
    "ltr"
  )
  Assert.strictEquals(
    Story.parts(DirectionProvider, { model: {}, props: { direction: "rtl" } })
      .direction,
    "rtl"
  )
})
