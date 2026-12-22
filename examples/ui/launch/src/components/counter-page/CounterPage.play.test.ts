import { it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { CounterPage } from "./CounterPage.ts"

const count = HtmlLocator.role("status")
const increment = HtmlLocator.role("button", { name: "Increment" })

it.layer(TestHost.layer())("Effect UI counter page", (it) => {
  it.effect("updates LabeledCounter's own Model and drops it when the counter is hidden", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(CounterPage, {})
      yield* play.click(increment)
      yield* play.expect(count).toHaveText("1")
      yield* play.click(
        HtmlLocator.role("button", { name: "Hide counter" })
      )
      yield* play.expect(count).toBeAbsent()
      yield* play.click(
        HtmlLocator.role("button", { name: "Show counter" })
      )
      yield* play.expect(count).toHaveText("0")
    }))
})
