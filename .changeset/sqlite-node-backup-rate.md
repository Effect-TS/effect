---
"@effect/sql-sqlite-node": patch
---

Add a `rate` option to `SqliteClient.backup`, so a backup can finish while other connections keep writing.
