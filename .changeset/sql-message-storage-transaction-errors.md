---
"effect": patch
---

Preserve typed `SqlError` failures raised inside `SqlMessageStorage.withTransaction` instead of converting them into defects, while still turning transaction-control failures (`BEGIN`, `SAVEPOINT`, `COMMIT`) into defects. Custom `SqlClient` wrappers must preserve failure `Cause` annotations for body `SqlError`s to stay typed; rebuilding failures with `Effect.fail` still turns body `SqlError`s into defects (other typed errors remain unaffected).
