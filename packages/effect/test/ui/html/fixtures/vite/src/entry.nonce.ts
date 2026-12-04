import { Effect } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { document } from "virtual:effect/ui/document"
import { App, AppRoute, People } from "../../routed.ts"

export default HttpRouter.add("GET", "*", ({ source }) =>
  Effect.gen(function*() {
    const headers = source instanceof Request ? source.headers : undefined
    const nonce = headers?.get("x-nonce") ?? undefined
    const noncePlaceholder = headers?.get("x-nonce-placeholder") ?? undefined
    const rendered = yield* HtmlServer.renderToHtml(App, { route: AppRoute.Home() })
    return HttpServerResponse.text(document(rendered, { nonce, noncePlaceholder }), {
      contentType: "text/html; charset=utf-8"
    })
  }).pipe(Effect.provide(People.layer)))
