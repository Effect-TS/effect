import { layer } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { AppCases } from "./App.cases.ts"

layer(TestHost.layer())("App", (it) => {
  it.effect("runs the greeting command again on retry", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.fromCase(AppCases.filled)
      yield* play.click(HtmlLocator.role("button", { name: "Say hello" }))
      yield* play.expect(HtmlLocator.role("alert")).toHaveText(
        "Couldn’t say hello. Please try again."
      )
      yield* play.click(HtmlLocator.role("button", { name: "Retry" }))
      yield* play.expect(HtmlLocator.role("heading")).toHaveText("Hello, Ada!")
    }))
})
