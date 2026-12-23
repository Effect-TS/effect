---
"effect": patch
"@effect/sql-sqlite-do": patch
---

Fix three or more overlapping `sql.withTransaction` calls on a Durable Object SQLite client hanging when their bodies wait on a timer.
