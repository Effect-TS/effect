---
"@effect/sql-sqlite-node": patch
---

Support streaming queries in `SqliteClient`, reading rows incrementally instead of dying with "executeStream not implemented".
