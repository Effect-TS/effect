---
"effect": patch
---

`Query.StreamService` now accepts `persist: true` with `QueryPersistence` to show the latest saved stream value as a stale `Success` while reconnecting, until the first live value replaces it. Optimistic patches are not persisted.
