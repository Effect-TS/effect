---
"effect": minor
---

Allow `RequestResolver.persisted` with requests that declare an error schema, and log store failures instead of failing requests with them.

### Breaking changes

- Requests no longer fail with `PersistenceError` when a `persisted` store read fails; the underlying resolver runs instead. Remove handlers for that error.
- `Persistable.Class` no longer adds `PersistenceError | SchemaError` to the request error. If your resolver fails with them itself, declare them in the `error` schema or set `requestError: PersistenceError | SchemaError`.
