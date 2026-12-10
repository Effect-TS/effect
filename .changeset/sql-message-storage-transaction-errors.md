---
"effect": patch
---

Preserve typed `SqlError` failures raised inside `SqlMessageStorage.withTransaction` instead of converting them into defects, while still turning transaction-control failures (`BEGIN`, `SAVEPOINT`, `COMMIT`) into defects.
