---
"@effect/sql-pg": patch
---

Stop `PgPool` from emitting `sql.connect` spans for sessions opened by checkouts that run with tracing disabled.
