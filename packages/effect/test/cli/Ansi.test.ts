import { it } from "@effect/vitest"
import * as Ansi from "effect/cli/internal/ansi"
import { Assert } from "effect/testing"

it("emits a standard CSI horizontal absolute sequence", () => {
  Assert.strictEquals(Ansi.cursorTo(0), "\x1b[1G")
})

it("emits a standard CSI cursor-position sequence", () => {
  Assert.strictEquals(Ansi.cursorTo(2, 3), "\x1b[4;3H")
})
