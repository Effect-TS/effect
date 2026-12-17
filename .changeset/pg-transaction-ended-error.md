---
"effect": patch
"@effect/sql-pg": patch
---

Fix `PgClient` statements and nested transactions failing with a generic "transaction has already ended" error instead of the connection's error after PostgreSQL ends the session.
