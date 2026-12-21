---
"effect": patch
---

Speed up `HttpBody.jsonSchema`, `HttpServerResponse.schemaJson`, `HttpServerResponse.json`, and `HttpClientRequest.schemaBodyJson` by avoiding intermediate `Effect` wrappers when synchronous schema encoding succeeds or fails immediately.
