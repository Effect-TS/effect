---
"@effect/sql-mssql": patch
"@effect/sql-sqlite-do": patch
---

Fix MSSQL and Durable Object SQLite statements running on another client's connection inside that client's `withTransaction`.
