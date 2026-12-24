import { DomainsApi } from "#domain/api/DomainsApi"
import { searchSample } from "#domain/domains/Domain"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"

const DomainsHandlers = HttpApiBuilder.group(
  DomainsApi,
  "domains",
  (handlers) =>
    handlers.handle(
      "search",
      ({ query }) => Effect.sync(() => searchSample(query))
    )
)

export const DomainsApiLive = HttpApiBuilder.layer(DomainsApi).pipe(
  Layer.provide([DomainsHandlers, HttpServer.layerServices])
)
