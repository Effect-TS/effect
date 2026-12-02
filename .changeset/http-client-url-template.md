---
"effect": minor
---

`HttpApiClient` client spans now record the endpoint path as `url.template` and are named like `GET /users/:id` instead of `GET`, and `HttpClientRequest.setUrlTemplate` does the same for other requests. Provide `HttpClient.SpanNameGenerator` with `(request) => request.method` to restore method-only names.
