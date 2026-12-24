---
"@effect/openapi-generator": patch
---

Fix generated HTTP clients omitting request bodies declared with JSON media types other than `application/json`, such as `application/vnd.api+json`.
