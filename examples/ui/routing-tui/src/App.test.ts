import { OpenTuiTest } from "@effect/ui-opentui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { RouterStack } from "effect/ui"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"

describe("routing TUI", () => {
  it.effect("opens an issue on Enter, goes back on Esc, and quits on Esc", () =>
    Effect.gen(function*() {
      const app = yield* OpenTuiTest.mount(App, RouterStack.props(AppRoute), {
        width: 70,
        height: 12
      })
      Assert.strictEquals(app.titles.at(-1), "Issues")

      yield* app.pressArrow("down")
      yield* app.pressEnter
      Assert.includes(app.captureFrame(), "Searching 10k rows")
      Assert.strictEquals(app.titles.at(-1), "Issue #2")

      yield* app.pressEscape
      Assert.includes(app.captureFrame(), "#1 Crash on start")
      Assert.strictEquals(app.titles.at(-1), "Issues")

      yield* app.pressEscape
      Assert.strictEquals(app.setup.renderer.isDestroyed, true)
    }).pipe(Effect.provide(RouterStack.layer({ routes: AppRoute }))))
})
