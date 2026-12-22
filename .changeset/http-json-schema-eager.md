---
"effect": patch
---

Reduce the overhead of `HttpBody.jsonSchema`, `HttpServerResponse.schemaJson`, and `HttpClientRequest.schemaBodyJson` for schemas that encode synchronously.
