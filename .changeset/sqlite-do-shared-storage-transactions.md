---
"@effect/sql-sqlite-do": patch
---

Fix lost writes and hangs when several `SqliteClient`s over the same Durable Object storage overlap with a transaction.
