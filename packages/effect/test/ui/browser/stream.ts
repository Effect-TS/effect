import { Effect, Layer } from "effect"
import { HtmlHydrate } from "effect/ui/html"
import { App, layerApi } from "./stream-app.ts"

const page = globalThis as any
page.fetched = []
page.hydratedAt = performance.now()

HtmlHydrate.hydrate(
  App,
  {},
  document.getElementById("app")!,
  JSON.parse(document.getElementById("state")!.textContent!)
).pipe(
  Layer.provide(layerApi((id) =>
    Effect.sync(() => {
      page.fetched.push(id)
      return `${id} from the browser`
    })
  )),
  Layer.launch,
  Effect.runFork
)
