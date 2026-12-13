---
"effect": patch
---

Allow `RequestResolver.persisted` to accept `Persistable` requests that declare an `error` schema, and add `Persistable.RequestError` for the errors a persisted request lookup can fail with.
