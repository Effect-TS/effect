---
"effect": minor
---

Allow `RequestResolver.persisted` with requests that declare an error schema, and reject requests whose error type cannot hold the `PersistenceError` or `SchemaError` a failed store read produces.

Migration: a `Persistable.Class` that overrides `requestError` without `PersistenceError | SchemaError` (for example `requestError: never`) no longer type-checks with `persisted`. Remove the override to restore the default persistence errors, or include both errors in it.
