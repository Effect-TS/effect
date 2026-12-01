---
"effect": patch
---

`Query.StreamService` now accepts `persist: true`, saving the latest raw stream value via `QueryPersistence` and restoring it as a stale `Success` while reconnecting.
