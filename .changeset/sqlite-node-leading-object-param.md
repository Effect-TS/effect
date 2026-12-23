---
"@effect/sql-sqlite-node": patch
---

Fix `SqliteClient` queries silently shifting values when the first parameter is a `Date` or another unsupported object; they now fail with `SqlError`.
