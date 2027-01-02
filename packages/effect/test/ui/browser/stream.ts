import { Effect, Layer } from "effect"
import { BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { App, AppRoute, layerApi } from "./stream-app.ts"

const page = globalThis as any
page.fetched = []
page.hydratedAt = performance.now()

HtmlHydrate.hydrate(
  App,
  {},
  document.getElementById("app")!,
  JSON.parse(document.getElementById("state")!.textContent!)
).pipe(
  Layer.provide([
    // The page's strict CSP blocks the live region's inline style.
    BrowserRouter.layer({ routes: AppRoute, announce: false }),
    layerApi((id) =>
      Effect.sync(() => {
        page.fetched.push(id)
        return `${id} from the browser`
      })
    )
  ]),
  Layer.launch,
  Effect.runFork
)
