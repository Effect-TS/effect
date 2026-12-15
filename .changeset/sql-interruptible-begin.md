---
"effect": patch
"@effect/sql-pg": patch
"@effect/sql-mysql2": patch
---

Interrupting or timing out `withTransaction` on PostgreSQL and MySQL now also stops a top-level `BEGIN` that the server has not answered, instead of waiting for the database to respond. On MySQL, a connection whose `ROLLBACK` fails is now closed instead of returned to the pool with its transaction possibly still open.
