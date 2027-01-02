import { Effect, Layer } from "effect"
import { HtmlHydrate } from "effect/ui/html"
import { App } from "./App.ts"

const container = document.getElementById("app")!
const code = container.querySelector("code")!
const nodes = Array.from(code.childNodes)
HtmlHydrate.hydrate(App, {}, container, JSON.parse(document.getElementById("state")!.textContent!)).pipe(
  Layer.tap(() =>
    Effect.sync(() => {
      container.dataset.adopted = String(
        code === container.querySelector("code") && nodes.length === code.childNodes.length &&
          nodes.every((node, i) => node === code.childNodes[i])
      )
    })
  ),
  Layer.launch,
  Effect.runFork
)
