---
"@effect/sql-sqlite-node": patch
---

Fix `SqliteClient.backup` and `SqliteClient.loadExtension` waiting forever inside `withTransaction` of the same client.
