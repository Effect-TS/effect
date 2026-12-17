---
"effect": patch
---

Fix persisted `WithTransaction` entity requests on entities with `disableFatalDefects` saving a deadlock, serialization failure or lost connection as a permanent defect reply; the request now runs again after a backoff.
