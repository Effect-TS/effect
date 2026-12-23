import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { ApiClient } from "./api/services/ApiClient.ts"
import { App } from "./App.ts"
import { bootstrapConfig } from "./bootstrap.ts"
import { AppRoute } from "./routes.ts"

const Main = Layer.effectDiscard(Effect.gen(function*() {
  const root = yield* HtmlHydrate.hydrateEffect(
    App,
    Router.props(AppRoute),
    document.getElementById("app")!,
    JSON.parse(document.getElementById("state")!.textContent!)
  )
  yield* root.adopted
  document.dispatchEvent(new Event(bootstrapConfig.readyEvent))
})).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    // Static builds have no /api/domains endpoint; search the sample catalog.
    import.meta.env.PROD
      ? ApiClient.layerSample
      : ApiClient.layerHttp.pipe(Layer.provide(FetchHttpClient.layer))
  ])
)

Layer.launch(Main).pipe(Effect.runFork)
