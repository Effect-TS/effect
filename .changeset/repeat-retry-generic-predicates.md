---
"effect": patch
---

Fix `Effect.repeat`, `Effect.retry` and `HttpClient.retry` inferring `unknown` errors and services when `while` or `until` is a generic function such as `identity` or returns `never`. Predicates that return `boolean | Effect` now contribute the effect's errors and services.
