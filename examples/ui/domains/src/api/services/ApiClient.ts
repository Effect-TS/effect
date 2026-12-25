import { DomainsApi } from "#domain/api/DomainsApi"
import {
  type Domain,
  type DomainSearch,
  searchSample,
  SearchUnavailable
} from "#domain/domains/Domain"
import { Context, Effect, Layer } from "effect"
import { HttpApiClient } from "effect/http-api"

export class ApiClient extends Context.Service<ApiClient, {
  readonly searchDomains: (
    search: DomainSearch
  ) => Effect.Effect<ReadonlyArray<Domain>, SearchUnavailable>
}>()("api/ApiClient") {
  static readonly layerHttp = Layer.effect(
    ApiClient,
    Effect.gen(function*() {
      const client = yield* HttpApiClient.make(DomainsApi)
      return ApiClient.of({
        searchDomains: Effect.fn("ApiClient.searchDomains")(
          (query) => client.domains.search({ query }),
          Effect.mapError(() => new SearchUnavailable())
        )
      })
    })
  )

  // Prerendering, static builds and tests use the same catalog as the
  // development server without making a network request.
  static readonly layerSample = Layer.succeed(ApiClient)(
    ApiClient.of({
      searchDomains: (search) => Effect.sync(() => searchSample(search))
    })
  )
}
