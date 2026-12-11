---
"effect": patch
---

Preserve typed `SqlError` failures from the body of `SqlMessageStorage.withTransaction` while still turning transaction-control `SqlError`s (`BEGIN`, `SAVEPOINT`, `COMMIT`) into defects. Custom `SqlClient` wrappers must preserve `Cause` annotations for body `SqlError`s to stay typed; rebuilding failures with `Effect.fail` turns body `SqlError`s into defects without affecting other typed errors.
