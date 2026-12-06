import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerRequest } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { document } from "virtual:effect/ui/document"
import { App, AppRoute, People } from "../../routed.ts"

const NonceMiddleware = HttpRouter.middleware((httpEffect) =>
  Effect.flatMap(
    HttpServerRequest.HttpServerRequest,
    (request) => Effect.provideService(httpEffect, HtmlServer.Nonce, request.headers["x-nonce"])
  )
).layer

export default layerHttp(App, { routes: AppRoute, document }).pipe(
  Layer.provide([People.layer, NonceMiddleware])
)
