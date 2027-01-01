/// <reference types="effect/ui/html/HtmlServerViteDocument" />
import { Layer } from "effect"
import type { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { document } from "virtual:effect/ui/document"
import { ApiClient } from "./api/services/ApiClient.ts"
import { App } from "./App.ts"
import { bootstrapConfig, bootstrapSearch } from "./bootstrap.ts"
import { normalizeLabel } from "./domain/domains/Domain.ts"
import { AppRoute } from "./routes.ts"
import { DomainsApiLive } from "./server/DomainsApiLive.ts"

// Runs before the client entry loads, so typing during startup shows at once.
const bootstrap = `<script>(${bootstrapSearch.toString()})(${
  JSON.stringify(bootstrapConfig)
}, ${normalizeLabel.toString()})</script>`

const page = (rendered: HtmlServer.Rendered<unknown>): string => {
  const html = document(rendered)
  const end = html.lastIndexOf("</body>")
  return html.slice(0, end) + bootstrap + html.slice(end)
}

// The pages and `/api/domains`, served per request in dev. A build
// prerenders the landing page and the 404 page.
export default Layer.mergeAll(
  DomainsApiLive,
  layerHttp(App, {
    routes: AppRoute,
    budget: "300 millis",
    document: page
  })
).pipe(Layer.provide(ApiClient.layerSample))

export const prerender = [
  AppRoute.Search.href(),
  AppRoute.NotFound.href({ params: { "*": "404" } })
]
