import { RouterStack } from "@effect/ui"
import { OpenTuiTest } from "@effect/ui-opentui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"

describe("routing TUI", () => {
  it.effect("opens an issue on Enter, goes back on Esc, and quits on Esc", () =>
    Effect.gen(function*() {
      const app = yield* OpenTuiTest.mount(App, RouterStack.props(AppRoute), {
        width: 70,
        height: 12
      })
      expect(app.titles.at(-1)).toBe("Issues")

      yield* app.pressArrow("down")
      yield* app.pressEnter
      expect(app.captureFrame()).toContain("Searching 10k rows")
      expect(app.titles.at(-1)).toBe("Issue #2")

      yield* app.pressEscape
      expect(app.captureFrame()).toContain("#1 Crash on start")
      expect(app.titles.at(-1)).toBe("Issues")

      yield* app.pressEscape
      expect(app.setup.renderer.isDestroyed).toBe(true)
    }).pipe(Effect.provide(RouterStack.layer({ routes: AppRoute }))))
})
