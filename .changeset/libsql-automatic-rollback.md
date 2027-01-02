---
"@effect/sql-libsql": patch
---

Keep the typed `SqlError` when SQLite ends a transaction on a local libSQL database itself, for example on `INSERT OR ROLLBACK`, instead of adding a defect from the cleanup.
