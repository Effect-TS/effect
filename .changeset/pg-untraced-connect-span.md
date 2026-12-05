---
"@effect/sql-pg": patch
---

`PgPool` no longer emits a `sql.connect` span for a connection attempt that starts while only checkouts with tracing disabled are waiting. Startup and background refills keep the pool's tracing setting.
