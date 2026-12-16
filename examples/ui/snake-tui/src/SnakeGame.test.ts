import { OpenTuiTest } from "@effect/ui-opentui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { SnakeGameMessage } from "snake/SnakeGameLogic"
import { SnakeGame } from "./SnakeGame.ts"

describe("SnakeGame TUI", () => {
  it.effect("starts on space, turns on arrows, advances on tick, and quits on q", () =>
    Effect.gen(function*() {
      const app = yield* OpenTuiTest.mount(SnakeGame, {}, {
        width: 50,
        height: 30
      })

      Assert.strictEquals(app.root.model()?.gameState, "NotStarted")
      Assert.equals(app.titles, ["Snake | 0 pts"])
      Assert.includes(app.captureFrame(), "Press SPACE to start")

      yield* app.pressKey(" ")
      Assert.strictEquals(app.root.model()?.gameState, "Playing")

      yield* app.pressArrow("down")
      Assert.strictEquals(app.root.model()?.nextDirection, "Down")

      app.root.send(SnakeGameMessage.TickedClock())
      yield* app.settle
      Assert.strictEquals(app.root.model()?.direction, "Down")

      yield* app.pressKey("q")
      Assert.strictEquals(app.setup.renderer.isDestroyed, true)
    }))
})
