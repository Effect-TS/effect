---
"effect": patch
---

Add `HttpClientRequest.setUrlTemplate` to record `url.template` on client spans, and set it to the endpoint path in `HttpApiClient`, so its spans are now named like `GET /users/:id` instead of `GET`; provide `HttpClient.SpanNameGenerator` with `(request) => request.method` to keep bare method names.
