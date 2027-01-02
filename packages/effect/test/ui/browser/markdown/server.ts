import { Effect } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { document } from "virtual:effect/ui/document"
import { App } from "./App.ts"

export default HttpRouter.add(
  "GET",
  "/",
  HtmlServer.renderToHtml(App, {}).pipe(
    Effect.map((page) => HttpServerResponse.html(document(page)))
  )
)

export const prerender = ["/"]
