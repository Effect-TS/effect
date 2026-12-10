---
"effect": minor
"@effect/openapi-generator": minor
---

Add RFC 2324 and RFC 7168 coffee and tea support through `Htcpcp`, schema-first `HttpApiHtcpcp` endpoints, and `@effect/openapi-generator` operation generation.

Exhaustive switches and records over `HttpMethod` must handle `BREW`, `PROPFIND` and `WHEN`. Use `HttpClient.make` to supply the new method helpers on a custom HTTP client.
