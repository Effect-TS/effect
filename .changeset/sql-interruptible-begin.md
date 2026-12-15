---
"effect": patch
"@effect/sql-pg": patch
"@effect/sql-mysql2": patch
---

Interrupting or timing out `withTransaction` on PostgreSQL and MySQL now also stops a top-level `BEGIN` that the server has not answered, instead of waiting for the database to respond.
