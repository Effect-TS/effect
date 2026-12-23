import { ApiClient } from "#api/services/ApiClient"
import { Domain, DomainSearch, SearchUnavailable } from "#domain/domains/Domain"
import { Schema } from "effect"
import { Query } from "effect/ui"

export class SearchDomains extends Query.Service<SearchDomains>()(
  "domains/SearchDomains",
  {
    args: DomainSearch.fields,
    success: Schema.Array(Domain),
    error: SearchUnavailable,
    staleTime: "5 minutes"
  }
) {
  static readonly layer = this.toLayer(
    ApiClient.useSync((api) => api.searchDomains)
  )
}
