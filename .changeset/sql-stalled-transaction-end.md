---
"effect": patch
"@effect/sql-pg": patch
"@effect/sql-mysql2": patch
---

Fix interrupting or timing out `SqlClient.withTransaction` hanging on PostgreSQL and MySQL when the server never answers `COMMIT`, `ROLLBACK` or a savepoint statement; after 5 seconds the connection is now closed.
