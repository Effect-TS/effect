---
"effect": minor
---

Fix `WithTransaction` entity requests saving deadlocks, lost connections and failed transaction starts as permanent replies; they now run again after a backoff.

- `MessageStorage.withTransaction` fails with `PersistenceError` when the transaction cannot begin or commit, instead of dying, and `SqlMessageStorage` keeps the body's own `SqlError` as a typed failure. Handle `PersistenceError` where you call it directly.
- Custom `MessageStorage` implementations must add `isProcessed`, which waits for a transaction still committing the request's reply. `isRetryableError` is optional and defaults to `false`.
