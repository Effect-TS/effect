---
"effect": patch
---

Allow `RequestResolver.persisted` with requests that declare an error schema, and reject requests whose error type cannot hold the `PersistenceError` or `SchemaError` it can fail with.
