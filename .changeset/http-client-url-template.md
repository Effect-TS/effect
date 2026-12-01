---
"effect": minor
---

`HttpApiClient` now records the endpoint path as `url.template` and defaults to span names such as `GET /users/:id` instead of `GET`; use `HttpClientRequest.setUrlTemplate` to set a template on other client requests. Provide `HttpClient.SpanNameGenerator` with `(request) => request.method` to restore method-only names.
