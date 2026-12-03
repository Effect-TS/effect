import { Effect } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { document } from "virtual:effect/ui/document"
import { App, AppRoute, People } from "../../routed.ts"

export default HttpRouter.add("GET", "*", ({ source }) =>
  Effect.gen(function*() {
    const nonce = source instanceof Request ? source.headers.get("x-nonce") ?? undefined : undefined
    const rendered = yield* HtmlServer.renderToHtml(App, { route: AppRoute.Home() })
    return HttpServerResponse.text(document(rendered, { nonce }), { contentType: "text/html; charset=utf-8" })
  }).pipe(Effect.provide(People.layer)))
