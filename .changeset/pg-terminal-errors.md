---
"@effect/sql-pg": patch
---

Fix `PgClient` and `PgConnection` to fail active statements immediately and close the connection when PostgreSQL reports `FATAL` or `PANIC`.
