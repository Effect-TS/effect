---
"effect": minor
---

Fix persisted `WithTransaction` entity requests on entities with `disableFatalDefects` saving a deadlock, serialization failure or lost connection as a permanent defect reply; the request now runs again after a backoff.

- Custom `MessageStorage` and `MessageStorage.Encoded` implementations must add `isRetryableError`, which reports whether a handler defect is a transient storage failure. Use `constFalse` when the storage has none.
