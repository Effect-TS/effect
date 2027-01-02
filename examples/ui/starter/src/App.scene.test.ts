import { it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { App, AppMessage, SayHello } from "./App.ts"

const name = HtmlLocator.role("textbox", { name: "Your name" })
const submit = HtmlLocator.role("button", { name: "Say hello" })

it.effect("requires a name and shows the result in the heading", () =>
  Effect.gen(function*() {
    const scene = yield* HtmlScene.make(App, {})
    scene.expect(submit).toBeDisabled()
      .type(name, "   ")
      .expect(submit).toBeDisabled()
      .type(name, "Sam")
      .expect(name).toHaveValue("Sam")
      .click(submit)
      .expectExact(SayHello.make({ name: "Sam" }))
      .expect(name).toBeDisabled()
      .expect(HtmlLocator.role("button", { name: "Saying hello…" }))
      .toBeDisabled()
      .resolve(SayHello, AppMessage.SucceededGreeting({ text: "Hi, Sam!" }))
      .expect(HtmlLocator.role("heading")).toHaveText("Hi, Sam!")
      .expect(submit).toBeEnabled()
  }))
