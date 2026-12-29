---
"effect": patch
---

Fix `Effect.repeat`, `Effect.retry` and `HttpClient.retry` inferring `unknown` errors and services when `while` or `until` is a generic function such as `identity`.
