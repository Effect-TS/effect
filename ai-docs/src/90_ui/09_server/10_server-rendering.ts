/**
 * @title Rendering pages on the server
 *
 * Serve pages with `layerHttp` next to a JSON API on one `HttpRouter`.
 */
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import { HtmlServer } from "effect/ui/html"
// `layerHttp` has its own entry point so a browser bundle that imports
// `effect/ui/html` never pulls in the HTTP server modules.
import { NotesApi } from "#server/NotesApi"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { createServer } from "node:http"
import { App } from "../fixtures/App.ts"
import { AppRoute } from "../fixtures/routes.ts"

const port = 3000

// The server renders the same `App` the browser mounts, and the pages
// provide the same domain Layers, so the render reads notes through
// `Notes.layerHttp` and its relative `/api` URLs. The browser resolves those
// against the page; the server has no page, so point the client at the
// server's own address.
const ApiClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequest(HttpClientRequest.prependUrl(`http://localhost:${port}`))
  )
).pipe(Layer.provide(FetchHttpClient.layer))

// Only queries fetch on the server. Commands, other Subscriptions and
// `onMount` wait for the browser, so data that must be in the first HTML has
// to come from a component's `queries`.
const Pages = layerHttp(App, {
  routes: AppRoute,
  // How long the first HTML waits. Whatever misses it renders its loading
  // state. Size it to the page's data, not to the slowest possible request.
  budget: "300 millis",
  // Keeps the response open for the queries that missed the budget and sends
  // each result as it settles, up to this long after the request. Without it,
  // the browser starts those fetches again after hydration.
  deadline: "5 seconds",
  // `head` and the attributes come from the components' `head` and are
  // already escaped. Embed the state with `serializeState`, never
  // `JSON.stringify`, and treat it as public: it holds every settled query.
  // With an `index.html` template, use `HtmlServer.document(template, page)`.
  //
  // With `deadline`, the entry must be `async` and come after the state. Any
  // other module script runs only once the response has ended, so the page would
  // stay inert until the last result. `HtmlServer.document` does this for you.
  document: (page) =>
    `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8">${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" async src="/client.js"></script>
  </body>
</html>`
}).pipe(
  // Services provided here are built once and shared by every request. For a
  // per-request service, such as the signed-in user, call
  // `HtmlServer.renderToHtml`, or `renderToStream` for late results, from your
  // own route handler instead.
  Layer.provide(ApiClient)
)

// `layerHttp` adds a `GET *` route, and the router prefers the API's more
// specific paths. A real server also serves `/client.js`, the bundle of the
// hydration example.
const Main = HttpRouter.serve(Layer.mergeAll(NotesApi, Pages)).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port }))
)

Layer.launch(Main).pipe(NodeRuntime.runMain)
