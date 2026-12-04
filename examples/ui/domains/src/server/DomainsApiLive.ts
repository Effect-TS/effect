import { DomainsApi } from "#domain/DomainsApi"
import { Domains } from "#domains/services/Domains"
import { Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"

const DomainsHandlers = HttpApiBuilder.group(
  DomainsApi,
  "domains",
  Effect.fn(function*(handlers) {
    const domains = yield* Domains
    return handlers.handle("search", ({ query }) => domains.search(query))
  })
)

export const DomainsApiLive = HttpApiBuilder.layer(DomainsApi).pipe(
  Layer.provide([DomainsHandlers, HttpServer.layerServices])
)
