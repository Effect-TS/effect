import { Effect } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { document } from "virtual:effect/ui/document"
import { App, AppRoute, People } from "../../routed.ts"

export default HttpRouter.add("GET", "*", (request) =>
  Effect.gen(function*() {
    const rendered = yield* HtmlServer.renderToHtml(App, { route: AppRoute.Home() })
    return HttpServerResponse.text(document(rendered, { nonce: request.headers["x-nonce"] }), {
      contentType: "text/html; charset=utf-8"
    })
  }).pipe(Effect.provide(People.layer)))
