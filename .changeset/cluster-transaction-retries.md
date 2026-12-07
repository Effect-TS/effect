---
"effect": minor
---

Fix `WithTransaction` entity requests storing deadlocks, lost connections and failed transaction starts as permanent replies; they now run again after a backoff.

- `MessageStorage.withTransaction` fails with `PersistenceError` when the transaction cannot begin or commit, instead of dying, and `SqlMessageStorage` keeps the wrapped effect's own `SqlError` as a typed failure. Handle `PersistenceError` where you call it directly.
- `MessageStorage` services now include `isRetryableError` and `isProcessed`. `MessageStorage.make` defaults `isRetryableError` to `false`. Custom storage must implement `isProcessed` so that it waits for a transaction still committing the request's reply.
