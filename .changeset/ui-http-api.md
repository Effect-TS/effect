---
"effect": patch
---

Add `UiHttpApi` to define Query and Command services from `HttpApi` endpoints with derived schemas. Transport and decode failures become `HttpApiClientError` values that serialize without URLs, headers or response bodies; declared endpoint and middleware errors remain unchanged and must be safe to expose.
